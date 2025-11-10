import Order from '../../models/orderSchema.js';
import Product from '../../models/productSchema.js';
import User from '../../models/userSchema.js';
import Wallet from '../../models/walletSchema.js';

// Load admin orders page
const loadOrders = async (req, res) => {
    try {
        const page = parseInt(req.query.page) || 1;
        const limit = 10;
        const skip = (page - 1) * limit;
        const search = req.query.search || '';
        const status = req.query.status || '';
        const sortBy = req.query.sortBy || 'createdOn';
        const sortOrder = req.query.sortOrder || 'desc';

        // Build search query - exclude failed payment orders
        let searchQuery = {
            $and: [
                { status: { $ne: 'Failed' } }, // Exclude failed payment orders
                {
                    $or: [
                        { status: { $ne: 'Cancelled' } },
                        { $and: [{ status: 'Cancelled' }, { paymentStatus: 'Completed' }] }
                    ]
                }
            ]
        };

        if (search) {
            searchQuery.$and = searchQuery.$and || [];
            searchQuery.$and.push({
                $or: [
                    { orderId: { $regex: search, $options: 'i' } },
                    { 'address.name': { $regex: search, $options: 'i' } },
                    { 'address.phone': { $regex: search, $options: 'i' } }
                ]
            });
        }

        if (status) {
            searchQuery.$and = searchQuery.$and || [];
            searchQuery.$and.push({ status: status });
        }

        // Build sort object
        const sortObj = {};
        sortObj[sortBy] = sortOrder === 'desc' ? -1 : 1;

        // Get orders with pagination
        const orders = await Order.find(searchQuery)
            .populate('userId', 'name email')
            .populate('orderItems.product', 'productName ProductImages')
            .sort(sortObj)
            .skip(skip)
            .limit(limit);

        const totalOrders = await Order.countDocuments(searchQuery);
        const totalPages = Math.ceil(totalOrders / limit);

        // Get order statistics
        const orderStats = await Order.aggregate([
            {
                $group: {
                    _id: '$status',
                    count: { $sum: 1 },
                    totalAmount: { $sum: { $toDouble: '$finalAmount' } }
                }
            }
        ]);

        res.render('adminOrders', {
            orders,
            currentPage: page,
            totalPages,
            totalOrders,
            search,
            status,
            sortBy,
            sortOrder,
            orderStats,
            title: 'Order Management'
        });

    } catch (error) {
        console.error('Error loading admin orders:', error);
        res.status(500).render('pageNotFound');
    }
};

// Get order details for admin
const getOrderDetails = async (req, res) => {
    try {
        const { orderId } = req.params;

        const order = await Order.findOne({
            $or: [
                { _id: orderId },
                { orderId: orderId }
            ]
        })
            .populate('userId', 'name email phone')
            .populate({
                path: 'orderItems.product',
                model: 'Product'
            })
            .populate('statusHistory.updatedBy', 'name')
            .lean();

        if (!order) {
            return res.status(404).render('pageNotFound');
        }
        order.orderItems?.forEach((item, index) => {
            console.log(`Item ${index + 1}:`, {
                hasProduct: !!item.product,
                productId: item.product?._id,
                productName: item.product?.productName,
                hasImages: !!item.product?.ProductImages,
                imageCount: item.product?.ProductImages?.length
            });
        });

        res.render('adminOrderDetails', {
            order,
            title: 'Order Details'
        });
    } catch (error) {
        console.error('Error loading admin order details:', error);
        console.error('Error stack:', error.stack);
        res.status(500).render('pageNotFound');
    }
};

// Update order status
const updateOrderStatus = async (req, res) => {
    try {
        const { orderId } = req.params;
        const { status, note } = req.body;
        const adminId = req.session.admin;
        console.log(adminId)

        if (!adminId) {
            return res.status(401).json({
                success: false,
                message: 'Admin authentication required'
            });
        }

        const validStatuses = ['Pending', 'Processing', 'Shipped', 'Out for Delivery', 'Delivered', 'Cancelled'];
        if (!validStatuses.includes(status)) {
            return res.status(400).json({
                success: false,
                message: 'Invalid status'
            });
        }

        const order = await Order.findOne({
            $or: [
                { _id: orderId },
                { orderId: orderId }
            ]
        });

        if (!order) {
            return res.status(404).json({
                success: false,
                message: 'Order not found'
            });
        }

        // CRITICAL: Prevent status changes if payment is not completed (except to Cancelled)
        if (order.paymentStatus !== 'Completed' && status !== 'Cancelled') {
            return res.status(400).json({
                success: false,
                message: 'Cannot update order status. Payment is not completed. Only cancellation is allowed for unpaid orders.'
            });
        }

        // Prevent status changes for cancelled or returned orders
        if (['Cancelled', 'Returned'].includes(order.status)) {
            return res.status(400).json({
                success: false,
                message: 'Cannot update status of cancelled or returned orders'
            });
        }

        // Prevent changing status after delivery (except to Returned)
        if (order.status === 'Delivered' && status !== 'Returned') {
            return res.status(400).json({
                success: false,
                message: 'Cannot change status of delivered orders. Only returns are allowed.'
            });
        }

        // Prevent backward status changes (e.g., from Shipped to Processing)
        const statusOrder = ['Pending', 'Processing', 'Shipped', 'Out for Delivery', 'Delivered'];
        const currentIndex = statusOrder.indexOf(order.status);
        const newIndex = statusOrder.indexOf(status);

        if (currentIndex !== -1 && newIndex !== -1 && newIndex < currentIndex && status !== 'Cancelled') {
            return res.status(400).json({
                success: false,
                message: 'Cannot move order backwards in the delivery process'
            });
        }

        // Update order status
        const oldStatus = order.status;
        order.status = status;

        // Set delivered date if status is delivered
        if (status === 'Delivered' && oldStatus !== 'Delivered') {
            order.deliveredOn = new Date();
            order.paymentStatus = 'Completed';
        }

        // Add to status history
        order.statusHistory.push({
            status: status,
            updatedBy: adminId,
            note: note || `Status updated from ${oldStatus} to ${status}`
        });

        await order.save();

        res.json({
            success: true,
            message: 'Order status updated successfully'
        });

    } catch (error) {
        console.error('Error updating order status:', error);
        res.status(500).json({
            success: false,
            message: 'Failed to update order status'
        });
    }
};

// Handle return request
const handleReturnRequest = async (req, res) => {
    try {
        const { orderId } = req.params;
        const { action, note } = req.body; // action: 'approve' or 'reject'
        const adminId = req.session.admin;

        if (!adminId) {
            return res.status(401).json({
                success: false,
                message: 'Admin authentication required'
            });
        }

        if (!['approve', 'reject'].includes(action)) {
            return res.status(400).json({
                success: false,
                message: 'Invalid action'
            });
        }

        const order = await Order.findOne({
            $or: [
                { _id: orderId },
                { orderId: orderId }
            ]
        }).populate('userId');

        if (!order) {
            return res.status(404).json({
                success: false,
                message: 'Order not found'
            });
        }

        if (order.returnStatus !== 'Requested') {
            return res.status(400).json({
                success: false,
                message: 'No pending return request found'
            });
        }

        if (action === 'approve') {
            // Approve return request
            order.status = 'Returned';
            order.returnStatus = 'Approved';

            // Update item return status
            order.orderItems.forEach(item => {
                if (item.returnStatus === 'Requested') {
                    item.returnStatus = 'Approved';
                }
            });

            // Calculate refund amount:
            // Use paid amount minus shipping for returns, ensure not refunded twice
            const totalPaid = parseInt(order.finalAmount) || 0;
            const refundAmount = Math.max(0, totalPaid - (order.shippingFee || 0));

            // Credit user's wallet using wallet service (creates proper Transaction record)
            try {
                const walletService = await import('../../services/walletService.js');
                await walletService.credit(order.userId._id, refundAmount, {
                    source: 'ORDER_RETURN_REFUND',
                    referenceModel: 'Order',
                    referenceId: order._id,
                    notes: `Refund for returned order ${order.orderId}`
                });
               
            } catch (walletError) {
                7888888888888888888888888888888888888888888
                return res.status(500).json({
                    success: false,
                    message: 'Failed to process refund'
                });
            }

            // Restore stock for returned items
            for (const item of order.orderItems) {
                if (item.returnStatus === 'Approved') {
                    const product = await Product.findById(item.product);
                    if (product) {
                        const variantIndex = product.variants.findIndex(v => v.storage === item.variant.storage);
                        if (variantIndex !== -1) {
                            product.variants[variantIndex].quantity += item.quantity;
                            await product.save();
                        }
                    }
                }
            }

            // Add to status history
            order.statusHistory.push({
                status: 'Returned',
                updatedBy: adminId,
                note: `Return approved. Refund of ₹${refundAmount} added to wallet. ${note || ''}`
            });

            await order.save();

            res.json({
                success: true,
                message: `Return approved. ₹${refundAmount} has been refunded to user's wallet.`
            });

        } else {
            // Reject return request
            order.returnStatus = 'Rejected';

            // Update item return status
            order.orderItems.forEach(item => {
                if (item.returnStatus === 'Requested') {
                    item.returnStatus = 'Rejected';
                }
            });

            // Add to status history
            order.statusHistory.push({
                status: order.status, // Keep current status
                updatedBy: adminId,
                note: `Return rejected. ${note || ''}`
            });

            await order.save();

            res.json({
                success: true,
                message: 'Return request rejected'
            });
        }

    } catch (error) {
        console.error('Error handling return request:', error);
        res.status(500).json({
            success: false,
            message: 'Failed to process return request'
        });
    }
};

// Get inventory/stock management data
const getInventoryData = async (req, res) => {
    try {
        const page = parseInt(req.query.page) || 1;
        const limit = 20;
        const skip = (page - 1) * limit;
        const search = req.query.search || '';
        const sortBy = req.query.sortBy || 'productName';
        const sortOrder = req.query.sortOrder || 'asc';

        // Build search query
        let searchQuery = {};
        if (search) {
            searchQuery.$or = [
                { productName: { $regex: search, $options: 'i' } },
                { 'brand.brandName': { $regex: search, $options: 'i' } }
            ];
        }

        // Build sort object
        const sortObj = {};
        sortObj[sortBy] = sortOrder === 'desc' ? -1 : 1;

        // Get products with stock information
        const products = await Product.find(searchQuery)
            .populate('brand', 'brandName')
            .populate('category', 'name')
            .sort(sortObj)
            .skip(skip)
            .limit(limit);

        const totalProducts = await Product.countDocuments(searchQuery);
        const totalPages = Math.ceil(totalProducts / limit);

        // Calculate stock statistics
        const stockStats = await Product.aggregate([
            {
                $unwind: '$variants'
            },
            {
                $group: {
                    _id: null,
                    totalProducts: { $sum: 1 },
                    lowStockProducts: {
                        $sum: {
                            $cond: [{ $lte: ['$variants.quantity', 10] }, 1, 0]
                        }
                    },
                    outOfStockProducts: {
                        $sum: {
                            $cond: [{ $eq: ['$variants.quantity', 0] }, 1, 0]
                        }
                    },
                    totalStock: { $sum: '$variants.quantity' }
                }
            }
        ]);

        res.render('admin/inventory', {
            products,
            currentPage: page,
            totalPages,
            totalProducts,
            search,
            sortBy,
            sortOrder,
            stockStats: stockStats[0] || { totalProducts: 0, lowStockProducts: 0, outOfStockProducts: 0, totalStock: 0 },
            title: 'Inventory Management'
        });

    } catch (error) {
        console.error('Error loading inventory data:', error);
        res.status(500).render('pageNotFound');
    }
};

// Update product stock
const updateProductStock = async (req, res) => {
    try {
        const { productId } = req.params;
        const { variantIndex, quantity } = req.body;

        if (quantity < 0) {
            return res.status(400).json({
                success: false,
                message: 'Quantity cannot be negative'
            });
        }

        const product = await Product.findById(productId);
        if (!product) {
            return res.status(404).json({
                success: false,
                message: 'Product not found'
            });
        }

        if (variantIndex < 0 || variantIndex >= product.variants.length) {
            return res.status(400).json({
                success: false,
                message: 'Invalid variant index'
            });
        }

        product.variants[variantIndex].quantity = parseInt(quantity);
        await product.save();

        res.json({
            success: true,
            message: 'Stock updated successfully'
        });

    } catch (error) {
        console.error('Error updating product stock:', error);
        res.status(500).json({
            success: false,
            message: 'Failed to update stock'
        });
    }
};

// Clear search filters
const clearFilters = async (req, res) => {
    try {
        const baseUrl = req.baseUrl + req.path.replace('/clear-filters', '');
        res.redirect(baseUrl);
    } catch (error) {
        console.error('Error clearing filters:', error);
        res.redirect('back');
    }
};

export {
    loadOrders,
    getOrderDetails,
    updateOrderStatus,
    handleReturnRequest,
    getInventoryData,
    updateProductStock,
    clearFilters
};