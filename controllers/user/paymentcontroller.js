const crypto = require('crypto');
const razorpay = require('../../config/razorpay');
const Cart = require('../../models/cartSchema');
const Product = require('../../models/productSchema');
const Address = require('../../models/addressSchema');
const Order = require('../../models/orderSchema');
const Coupon = require('../../models/couponSchema');

// Create Razorpay order and create a pending Order document
const createRazorpayOrder = async (req, res) => {
    try {
        const userId = req.session.user?._id || req.user?._id;
        const { addressId, couponCode } = req.body;

        if (!userId) {
            return res.status(401).json({ success: false, message: 'Please login to continue' });
        }

        if (!addressId) {
            return res.status(400).json({ success: false, message: 'Delivery address is required' });
        }

        // Fetch cart with product and variant details
        const cart = await Cart.findOne({ userId }).populate({
            path: 'items.productId',
            populate: [ { path: 'category' }, { path: 'brand' } ]
        });
        if (!cart || cart.items.length === 0) {
            return res.status(400).json({ success: false, message: 'Cart is empty' });
        }

        // Validate address
        const userAddresses = await Address.findOne({ userId });
        if (!userAddresses) {
            return res.status(400).json({ success: false, message: 'No addresses found' });
        }
        const selectedAddress = userAddresses.address.id(addressId);
        if (!selectedAddress) {
            return res.status(400).json({ success: false, message: 'Selected address not found' });
        }

        // Build order items and calculate totals
        let orderItems = [];
        let subtotal = 0;
        let stockErrors = [];

        for (const item of cart.items) {
            const product = item.productId;

            // Check if product is available
            if (!product || product.isBlocked || !product.category?.isListed || product.status === 'Discontinued') {
                stockErrors.push(`${product?.productName || 'Product'} is no longer available`);
                continue;
            }

            const variant = product.variants.find(v => v.storage === item.variantId);
            if (!variant) {
                stockErrors.push(`Selected variant for ${product.productName} is not available`);
                continue;
            }

            if (variant.quantity < item.quantity) {
                stockErrors.push(`Insufficient stock for ${product.productName}. Only ${variant.quantity} available.`);
                continue;
            }

            const itemTotal = item.quantity * variant.salePrice;
            subtotal += itemTotal;

            orderItems.push({
                product: product._id,
                quantity: item.quantity,
                price: variant.salePrice,
                variant: {
                    storage: variant.storage,
                    color: variant.color || 'Default'
                }
            });
        }

        if (stockErrors.length > 0) {
            return res.status(400).json({ success: false, message: stockErrors.join(', ') });
        }
        if (orderItems.length === 0) {
            return res.status(400).json({ success: false, message: 'No valid items in cart' });
        }

        // Apply coupon if eligible
        let discount = 0;
        let couponDetails = null;
        if (couponCode) {
            const coupon = await Coupon.findOne({
                name: couponCode,
                isList: true,
                expireOn: { $gt: new Date() }
            });
            if (coupon && subtotal >= coupon.minimumPrice) {
                // Ensure user hasn't used this coupon before on an order
                const existingOrder = await Order.findOne({
                    userId,
                    couponApplied: true,
                    'couponDetails.code': couponCode
                });
                if (!existingOrder) {
                    discount = Math.min(coupon.offerPrice, subtotal);
                    couponDetails = { code: couponCode, discount };
                }
            }
        }

        const discountedSubtotal = subtotal - discount;
        const tax = Math.round(discountedSubtotal * 0.18);
        const shippingFee = discountedSubtotal >= 500 ? 0 : 50;
        const finalAmount = discountedSubtotal + tax + shippingFee; // in INR

        // Create a pending order (do NOT deduct stock yet)
        const order = new Order({
            userId,
            orderItems,
            totalPrice: subtotal,
            discount,
            finalAmount: finalAmount.toString(),
            address: {
                name: selectedAddress.name,
                phone: selectedAddress.phone,
                altPhone: selectedAddress.altPhone,
                addressType: selectedAddress.addressType,
                city: selectedAddress.city,
                landmark: selectedAddress.landmark,
                state: selectedAddress.state
            },
            paymentMethod: 'Online',
            paymentStatus: 'Pending',
            status: 'Pending',
            invoiceDate: new Date(),
            couponApplied: discount > 0,
            couponDetails,
            tax,
            shippingFee,
            statusHistory: [{
                status: 'Pending',
                updatedBy: userId,
                note: 'Order created for online payment'
            }]
        });
        await order.save();

        // Create Razorpay order (amount in paise)
        const rpOrder = await razorpay.orders.create({
            amount: finalAmount * 100,
            currency: 'INR',
            receipt: order.orderId,
            notes: {
                order_id: order._id.toString(),
                user_id: userId.toString()
            }
        });

        return res.json({
            success: true,
            keyId: process.env.RAZORPAY_KEY_ID,
            razorpayOrderId: rpOrder.id,
            amount: rpOrder.amount,
            currency: rpOrder.currency,
            receipt: rpOrder.receipt,
            orderId: order._id,
            orderNumber: order.orderId
        });
    } catch (error) {
        console.error('Error creating Razorpay order:', error);
        return res.status(500).json({ success: false, message: 'Failed to initiate payment' });
    }
};

// Verify Razorpay payment signature and finalize order
const verifyRazorpayPayment = async (req, res) => {
    try {
        const userId = req.session.user?._id || req.user?._id;
        const { razorpay_order_id, razorpay_payment_id, razorpay_signature, orderId } = req.body;

        if (!userId) {
            return res.status(401).json({ success: false, message: 'Unauthorized' });
        }

        const order = await Order.findOne({ _id: orderId, userId });
        if (!order) {
            return res.status(404).json({ success: false, message: 'Order not found' });
        }

        if (order.paymentStatus === 'Completed') {
            return res.json({ success: true, redirectUrl: `/order-success/${order._id}` });
        }

        // Verify signature
        const generated_signature = crypto
            .createHmac('sha256', process.env.RAZORPAY_KEY_SECRET)
            .update(`${razorpay_order_id}|${razorpay_payment_id}`)
            .digest('hex');

        if (generated_signature === razorpay_signature) {
            // Payment success: update order, decrement stock, clear cart
            order.paymentStatus = 'Completed';
            order.paymentMethod = 'Online';
            order.status = 'Processing';
            order.statusHistory.push({
                status: 'Processing',
                updatedBy: userId,
                note: 'Payment completed via Razorpay'
            });
            await order.save();

            // Decrement product stock for each item
            for (const item of order.orderItems) {
                const product = await Product.findById(item.product);
                if (!product) continue;
                const variantIndex = product.variants.findIndex(v => v.storage === item.variant.storage);
                if (variantIndex !== -1) {
                    product.variants[variantIndex].quantity = Math.max(0, product.variants[variantIndex].quantity - item.quantity);
                    await product.save();
                }
            }

            // Clear user's cart
            await Cart.findOneAndUpdate({ userId }, { $set: { items: [] } });

            return res.json({ success: true, redirectUrl: `/order-success/${order._id}` });
        } else {
            // Payment failed/invalid signature
            order.paymentStatus = 'Failed';
            order.statusHistory.push({
                status: order.status,
                updatedBy: userId,
                note: 'Payment verification failed'
            });
            await order.save();

            return res.status(400).json({ success: false, redirectUrl: `/payment-failed/${order._id}` });
        }
    } catch (error) {
        console.error('Error verifying Razorpay payment:', error);
        return res.status(500).json({ success: false, message: 'Payment verification failed' });
    }
};

// Load order failure page with retry option
const loadOrderFailure = async (req, res) => {
    try {
        const { orderId } = req.params;
        const userId = req.session.user?._id || req.user?._id;

        if (!userId) return res.redirect('/login');

        const order = await Order.findOne({ _id: orderId, userId }).populate('orderItems.product');
        if (!order) return res.redirect('/orders');

        return res.render('orderFailure', {
            user: req.session.user || req.user,
            order,
            title: 'Payment Failed'
        });
    } catch (error) {
        console.error('Error loading order failure page:', error);
        return res.status(500).render('pageNotFound');
    }
};

// Retry payment: create a new Razorpay order for an existing order (not completed)
const retryRazorpayOrder = async (req, res) => {
    try {
        const userId = req.session.user?._id || req.user?._id;
        const { orderId } = req.params;

        if (!userId) {
            return res.status(401).json({ success: false, message: 'Unauthorized' });
        }

        const order = await Order.findOne({ _id: orderId, userId });
        if (!order) {
            return res.status(404).json({ success: false, message: 'Order not found' });
        }

        if (order.paymentStatus === 'Completed') {
            return res.json({ success: true, redirectUrl: `/order-success/${order._id}` });
        }

        // Optional: revalidate stock quickly
        for (const item of order.orderItems) {
            const product = await Product.findById(item.product);
            if (!product) {
                return res.status(400).json({ success: false, message: 'Product not available' });
            }
            const variant = product.variants.find(v => v.storage === item.variant.storage);
            if (!variant || variant.quantity < item.quantity) {
                return res.status(400).json({ success: false, message: `Insufficient stock for ${product.productName}` });
            }
        }

        // Create a new Razorpay order for retry
        const amount = parseInt(order.finalAmount, 10) * 100;
        const rpOrder = await razorpay.orders.create({
            amount,
            currency: 'INR',
            receipt: `${order.orderId}-RETRY-${Date.now()}`,
            notes: { order_id: order._id.toString(), user_id: userId.toString() }
        });

        return res.json({
            success: true,
            keyId: process.env.RAZORPAY_KEY_ID,
            razorpayOrderId: rpOrder.id,
            amount: rpOrder.amount,
            currency: rpOrder.currency,
            receipt: rpOrder.receipt,
            orderId: order._id,
            orderNumber: order.orderId
        });
    } catch (error) {
        console.error('Error retrying Razorpay order:', error);
        return res.status(500).json({ success: false, message: 'Failed to initiate retry payment' });
    }
};

module.exports = {
    createRazorpayOrder,
    verifyRazorpayPayment,
    loadOrderFailure,
    retryRazorpayOrder
};
