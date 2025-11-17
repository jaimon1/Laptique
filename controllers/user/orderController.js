import Order from '../../models/orderSchema.js';
import Product from '../../models/productSchema.js';
import Wallet from '../../models/walletSchema.js';
import User from '../../models/userSchema.js';
import PDFDocument from 'pdfkit';
import fs from 'fs';
import path from 'path';

async function creditWallet(userId, amount, description, orderId) {
    if (!amount || amount <= 0) return;
    
    try {
        // Use wallet service to properly credit wallet and create transaction
        const { credit } = await import('../../services/walletService.js');
        await credit(userId, amount, {
            source: 'ORDER_CANCEL_REFUND',
            referenceModel: 'Order',
            referenceId: orderId,
            notes: description
        });
    } catch (error) {
        throw error;
    }
}

// Load orders listing page
const loadOrders = async (req, res) => {
    try {
        const userId = req.session.user?._id || req.user?._id;
        
        if (!userId) {
            return res.redirect('/login');
        }

        const page = parseInt(req.query.page) || 1;
        const limit = 10;
        const skip = (page - 1) * limit;
        const search = req.query.search || '';

        // Build search query - show all orders including failed payments
        let searchQuery = { 
            userId
        };
        
        if (search) {
            searchQuery.$and = searchQuery.$and || [];
            searchQuery.$and.push({
                $or: [
                    { orderId: { $regex: search, $options: 'i' } },
                    { status: { $regex: search, $options: 'i' } }
                ]
            });
        }

        // Get orders with pagination
        const orders = await Order.find(searchQuery)
            .populate('orderItems.product')
            .sort({ createdOn: -1 })
            .skip(skip)
            .limit(limit);

        const totalOrders = await Order.countDocuments(searchQuery);
        const totalPages = Math.ceil(totalOrders / limit);

        res.render('orders', {
            user: req.session.user || req.user,
            orders,
            currentPage: page,
            totalPages,
            totalOrders,
            search,
            title: 'My Orders'
        });

    }catch (error) {
        console.error('Error loading orders:', error);
        res.status(500).render('pageNotFound');
    }
};

// Get order details
const getOrderDetails = async (req, res) => {
    try {
        const { orderId } = req.params;
        const userId = req.session.user?._id || req.user?._id;

        if (!userId) {
            return res.redirect('/login');
        }

        const order = await Order.findOne({ 
            $or: [
                { _id: orderId, userId },
                { orderId: orderId, userId }
            ]
        }).populate('orderItems.product');

        if (!order) {
            return res.status(404).render('pageNotFound');
        }

        res.render('orderDetails', {
            user: req.session.user || req.user,
            order,
            title: 'Order Details'
        });
    } catch (error) {
        console.error('Error loading order details:', error);
        res.status(500).render('pageNotFound');
    }
};

// Cancel entire order
const cancelOrder = async (req, res) => {
    try {
        const { orderId } = req.params;
        const { reason } = req.body;
        const userId = req.session.user?._id || req.user?._id;

        if (!userId) {
            return res.status(401).json({ 
                success: false, 
                message: 'Please login to cancel order' 
            });
        }

        const order = await Order.findOne({ 
            $or: [
                { _id: orderId, userId },
                { orderId: orderId, userId }
            ]
        }).populate('orderItems.product');

        if (!order) {
            return res.status(404).json({ 
                success: false, 
                message: 'Order not found' 
            });
        }

        if (!['Pending', 'Processing'].includes(order.status)) {
            return res.status(400).json({ 
                success: false, 
                message: 'Cannot cancel this order' 
            });
        }

        // Update order status
        order.status = 'Cancelled';
        order.cancelReason = reason || 'Cancelled by user';
        order.cancelledOn = new Date();

        // Update all order items status
        order.orderItems.forEach(item => {
            item.status = 'Cancelled';
            item.cancelReason = reason || 'Order cancelled by user';
        });

        // Add to status history
        order.statusHistory.push({
            status: 'Cancelled',
            updatedBy: userId,
            note: reason || 'Cancelled by user'
        });

        await order.save();

        // Restore stock for all items
        for (const item of order.orderItems) {
            const product = await Product.findById(item.product._id);
            if (product) {
                const variantIndex = product.variants.findIndex(v => v.storage === item.variant.storage);
                if (variantIndex !== -1) {
                    product.variants[variantIndex].quantity += item.quantity;
                    await product.save();
                }
            }
        }

        // Direct refund to wallet for prepaid payments (Online or Wallet)
        let refundAmount = 0;
        if (['Online', 'Wallet'].includes(order.paymentMethod) && order.paymentStatus === 'Completed') {
            refundAmount = parseInt(order.finalAmount);
            await creditWallet(userId, refundAmount, `Refund for cancelled order ${order.orderId}`, order._id);
        }

        res.json({ 
            success: true, 
            message: 'Order cancelled successfully',
            refunded: refundAmount > 0,
            refundAmount: refundAmount
        });

    } catch (error) {
        console.error('Error cancelling order:', error);
        res.status(500).json({ 
            success: false, 
            message: 'Failed to cancel order' 
        });
    }
};

// Cancel specific product in order
const cancelOrderItem = async (req, res) => {
    try {
        const { orderId, itemId } = req.params;
        const { reason } = req.body;
        const userId = req.session.user?._id || req.user?._id;

        if (!userId) {
            return res.status(401).json({ 
                success: false, 
                message: 'Please login to cancel item' 
            });
        }

        const order = await Order.findOne({ 
            $or: [
                { _id: orderId, userId },
                { orderId: orderId, userId }
            ]
        }).populate('orderItems.product');

        if (!order) {
            return res.status(404).json({ 
                success: false, 
                message: 'Order not found' 
            });
        }

        if (!['Pending', 'Processing'].includes(order.status)) {
            return res.status(400).json({ 
                success: false, 
                message: 'Cannot cancel items from this order' 
            });
        }

        const itemIndex = order.orderItems.findIndex(item => item._id.toString() === itemId);
        if (itemIndex === -1) {
            return res.status(404).json({ 
                success: false, 
                message: 'Item not found in order' 
            });
        }

        const item = order.orderItems[itemIndex];
        if (item.status === 'Cancelled') {
            return res.status(400).json({ 
                success: false, 
                message: 'Item is already cancelled' 
            });
        }

        // Update item status
        item.status = 'Cancelled';
        item.cancelReason = reason || 'Cancelled by user';

        // Calculate per-item refund if prepaid
        let refundAmount = 0;
        if (['Online', 'Wallet'].includes(order.paymentMethod) && order.paymentStatus === 'Completed') {
            const itemAmount = item.price * item.quantity;
            // proportionally include tax and shipping across active items before cancel
            const activeItemsBefore = order.orderItems.filter(it => it.status !== 'Cancelled');
            const subtotalBefore = activeItemsBefore.reduce((s, it) => s + it.price * it.quantity, 0);
            let proportion = subtotalBefore > 0 ? (itemAmount / subtotalBefore) : 0;
            const taxShare = Math.round((order.tax || 0) * proportion);
            const shippingShare = Math.round((order.shippingFee || 0) * proportion);
            refundAmount = itemAmount - Math.round((order.discount || 0) * proportion) + taxShare + shippingShare;
            await creditWallet(userId, refundAmount, `Refund for cancelled item in order ${order.orderId}`, order._id);
        }

        // Check if all items are cancelled
        const activeItems = order.orderItems.filter(item => item.status === 'Active');
        if (activeItems.length === 0) {
            order.status = 'Cancelled';
            order.cancelReason = 'All items cancelled';
            order.cancelledOn = new Date();
        }

        await order.save();

        // Restore stock for cancelled item
        const product = await Product.findById(item.product._id);
        if (product) {
            const variantIndex = product.variants.findIndex(v => v.storage === item.variant.storage);
            if (variantIndex !== -1) {
                product.variants[variantIndex].quantity += item.quantity;
                await product.save();
            }
        }

        res.json({ 
            success: true, 
            message: 'Item cancelled successfully',
            refunded: refundAmount > 0,
            refundAmount: refundAmount
        });

    } catch (error) {
        console.error('Error cancelling order item:', error);
        res.status(500).json({ 
            success: false, 
            message: 'Failed to cancel item' 
        });
    }
};

// Request return for entire order
const requestOrderReturn = async (req, res) => {
    try {
        const { orderId } = req.params;
        const { reason } = req.body;
        const userId = req.session.user?._id || req.user?._id;

        if (!userId) {
            return res.status(401).json({ 
                success: false, 
                message: 'Please login to request return' 
            });
        }

        if (!reason || reason.trim() === '') {
            return res.status(400).json({ 
                success: false, 
                message: 'Return reason is required' 
            });
        }

        const order = await Order.findOne({ 
            $or: [
                { _id: orderId, userId },
                { orderId: orderId, userId }
            ]
        });

        if (!order) {
            return res.status(404).json({ 
                success: false, 
                message: 'Order not found' 
            });
        }

        if (order.status !== 'Delivered') {
            return res.status(400).json({ 
                success: false, 
                message: 'Only delivered orders can be returned' 
            });
        }

        // Check if return window is still open (7 days)
        const deliveredDate = new Date(order.deliveredOn);
        const currentDate = new Date();
        const daysDifference = Math.floor((currentDate - deliveredDate) / (1000 * 60 * 60 * 24));

        if (daysDifference > 7) {
            return res.status(400).json({ 
                success: false, 
                message: 'Return window has expired. Returns are only allowed within 7 days of delivery.' 
            });
        }

        // Update order return status
        order.status = 'Return Request';
        order.returnStatus = 'Requested';
        order.returnReason = reason.trim();
        order.returnRequestedOn = new Date();

        // Update all active items return status
        order.orderItems.forEach(item => {
            if (item.status === 'Active') {
                item.returnStatus = 'Requested';
                item.returnReason = reason.trim();
            }
        });

        // Add to status history
        order.statusHistory.push({
            status: 'Return Request',
            updatedBy: userId,
            note: `Return requested: ${reason.trim()}`
        });

        await order.save();

        res.json({ 
            success: true, 
            message: 'Return request submitted successfully' 
        });

    } catch (error) {
        console.error('Error requesting order return:', error);
        res.status(500).json({ 
            success: false, 
            message: 'Failed to request return' 
        });
    }
};


const requestItemReturn = async (req, res) => {
    try {
        const { orderId, itemId } = req.params;
        const { reason } = req.body;
        const userId = req.session.user?._id || req.user?._id;

        if (!userId) {
            return res.status(401).json({ 
                success: false, 
                message: 'Please login to request return' 
            });
        }

        if (!reason || reason.trim() === '') {
            return res.status(400).json({ 
                success: false, 
                message: 'Return reason is required' 
            });
        }

        const order = await Order.findOne({ 
            $or: [
                { _id: orderId, userId },
                { orderId: orderId, userId }
            ]
        });

        if (!order) {
            return res.status(404).json({ 
                success: false, 
                message: 'Order not found' 
            });
        }

        if (order.status !== 'Delivered') {
            return res.status(400).json({ 
                success: false, 
                message: 'Only delivered orders can be returned' 
            });
        }

        const deliveredDate = new Date(order.deliveredOn);
        const currentDate = new Date();
        const daysDifference = Math.floor((currentDate - deliveredDate) / (1000 * 60 * 60 * 24));

        if (daysDifference > 7) {
            return res.status(400).json({ 
                success: false, 
                message: 'Return window has expired. Returns are only allowed within 7 days of delivery.' 
            });
        }

        const itemIndex = order.orderItems.findIndex(item => item._id.toString() === itemId);
        if (itemIndex === -1) {
            return res.status(404).json({ 
                success: false, 
                message: 'Item not found in order' 
            });
        }

        const item = order.orderItems[itemIndex];
        if (item.status !== 'Active') {
            return res.status(400).json({ 
                success: false, 
                message: 'This item cannot be returned' 
            });
        }

        if (item.returnStatus !== 'None') {
            return res.status(400).json({ 
                success: false, 
                message: 'Return request already exists for this item' 
            });
        }


        item.returnStatus = 'Requested';
        item.returnReason = reason.trim();

        const activeItems = order.orderItems.filter(item => item.status === 'Active');
        const returnRequestedItems = activeItems.filter(item => item.returnStatus === 'Requested');

        if (returnRequestedItems.length === activeItems.length) {
            order.status = 'Return Request';
            order.returnStatus = 'Requested';
            order.returnReason = 'Items return requested';
            order.returnRequestedOn = new Date();
        }

        await order.save();

        res.json({ 
            success: true, 
            message: 'Return request submitted successfully' 
        });

    } catch (error) {
        console.error('Error requesting item return:', error);
        res.status(500).json({ 
            success: false, 
            message: 'Failed to request return' 
        });
    }
};

// Download invoice
const downloadInvoice = async (req, res) => {
    try {
        const { orderId } = req.params;
        const userId = req.session.user?._id || req.user?._id;

        if (!userId) {
            return res.status(401).json({ 
                success: false, 
                message: 'Please login to download invoice' 
            });
        }

        const order = await Order.findOne({ 
            $or: [
                { _id: orderId, userId },
                { orderId: orderId, userId }
            ]
        }).populate('orderItems.product').populate('userId');

        if (!order) {
            return res.status(404).json({ 
                success: false, 
                message: 'Order not found' 
            });
        }

        // Create PDF document
        const doc = new PDFDocument({ margin: 50 });
        
        // Set response headers
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `attachment; filename=invoice-${order.orderId}.pdf`);
        
        // Pipe PDF to response
        doc.pipe(res);

        // Add company header
        doc.fontSize(20).text('LapTique', 50, 50);
        doc.fontSize(10).text('Premium Laptop Store', 50, 75);
        doc.text('Email: laptiqueLaptop@gmail.com', 50, 90);
        doc.text('Phone: +91 9061587964', 50, 105);

        // Add invoice title
        doc.fontSize(16).text('INVOICE', 400, 50);
        doc.fontSize(10).text(`Invoice #: ${order.orderId}`, 400, 75);
        doc.text(`Date: ${new Date(order.createdOn).toLocaleDateString()}`, 400, 90);
        doc.text(`Status: ${order.status}`, 400, 105);

        // Add customer details
        doc.fontSize(12).text('Bill To:', 50, 150);
        doc.fontSize(10).text(`${order.address.name}`, 50, 170);
        doc.text(`${order.address.landmark}`, 50, 185);
        doc.text(`${order.address.city}, ${order.address.state}`, 50, 200);
        doc.text(`Phone: ${order.address.phone}`, 50, 215);

        // Add order items table
        let yPosition = 260;
        doc.fontSize(12).text('Order Items:', 50, yPosition);
        yPosition += 20;

        // Table headers
        doc.fontSize(10);
        doc.text('Product', 50, yPosition);
        doc.text('Variant', 200, yPosition);
        doc.text('Qty', 300, yPosition);
        doc.text('Price', 350, yPosition);
        doc.text('Total', 450, yPosition);
        
        // Draw line under headers
        yPosition += 15;
        doc.moveTo(50, yPosition).lineTo(550, yPosition).stroke();
        yPosition += 10;

        // Add items
        order.orderItems.forEach(item => {
            if (item.status === 'Active') {
                doc.text(item.product.productName.substring(0, 25), 50, yPosition);
                doc.text(item.variant.storage || 'Default', 200, yPosition);
                doc.text(item.quantity.toString(), 300, yPosition);
                doc.text(`₹${item.price.toLocaleString()}`, 350, yPosition);
                doc.text(`₹${(item.price * item.quantity).toLocaleString()}`, 450, yPosition);
                yPosition += 20;
            }
        });

        // Add totals
        yPosition += 20;
        doc.moveTo(350, yPosition).lineTo(550, yPosition).stroke();
        yPosition += 15;

        doc.text('Subtotal:', 350, yPosition);
        doc.text(`₹${order.totalPrice.toLocaleString()}`, 450, yPosition);
        yPosition += 15;

        if (order.discount > 0) {
            doc.text('Discount:', 350, yPosition);
            doc.text(`-₹${order.discount.toLocaleString()}`, 450, yPosition);
            yPosition += 15;
        }

        doc.text('Tax (GST):', 350, yPosition);
        doc.text(`₹${order.tax.toLocaleString()}`, 450, yPosition);
        yPosition += 15;

        if (order.shippingFee > 0) {
            doc.text('Shipping:', 350, yPosition);
            doc.text(`₹${order.shippingFee.toLocaleString()}`, 450, yPosition);
            yPosition += 15;
        }

        // Final total
        doc.fontSize(12);
        doc.text('Total Amount:', 350, yPosition);
        doc.text(`₹${parseInt(order.finalAmount).toLocaleString()}`, 450, yPosition);

        // Add payment method
        yPosition += 30;
        doc.fontSize(10);
        doc.text(`Payment Method: ${order.paymentMethod === 'COD' ? 'Cash on Delivery' : order.paymentMethod}`, 50, yPosition);

        // Add footer
        doc.text('Thank you for shopping with LapTique!', 50, yPosition + 40);
        doc.text('For any queries, contact us at support@laptique.com', 50, yPosition + 55);

        // Finalize PDF
        doc.end();

    } catch (error) {
        console.error('Error generating invoice:', error);
        res.status(500).json({ 
            success: false, 
            message: 'Failed to generate invoice' 
        });
    }
};

export {
    loadOrders,
    getOrderDetails,
    cancelOrder,
    cancelOrderItem,
    requestOrderReturn,
    requestItemReturn,
    downloadInvoice
};