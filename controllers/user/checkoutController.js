const Cart = require('../../models/cartSchema');
const Product = require('../../models/productSchema');
const Address = require('../../models/addressSchema');
const Order = require('../../models/orderSchema');
const Coupon = require('../../models/couponSchema');
const User = require('../../models/userSchema');
const Wallet = require('../../models/walletSchema');

const loadCheckout = async (req, res) => {
    try {
        const userId = req.session.user?._id || req.user?._id;

        const cart = await Cart.findOne({ userId }).populate({
            path: 'items.productId',
            populate: [
                { path: 'category' },
                { path: 'brand' }
            ]
        });

        if (!cart || cart.items.length === 0) {
            return res.redirect('/cart');
        }

        const validItems = cart.items.filter(item => {
            const product = item.productId;
            return product &&
                !product.isBlocked &&
                product.category &&
                product.category.isListed &&
                product.status !== 'Discontinued';
        });

        if (validItems.length === 0) {
            return res.redirect('/cart');
        }


        let cartItems = [];
        let subtotal = 0;
        let totalItems = 0;

        for (const item of validItems) {
            const product = item.productId;
            const variant = product.variants.find(v => v.storage === item.variantId) || product.variants[0];

            if (variant.quantity < item.quantity) {
                req.session.checkoutError = `Insufficient stock for ${product.productName}. Only ${variant.quantity} available.`;
                return res.redirect('/cart');
            }

            const itemTotal = item.quantity * variant.salePrice;
            subtotal += itemTotal;
            totalItems += item.quantity;

            cartItems.push({
                ...item.toObject(),
                variant,
                itemTotal,
                product: product
            });
            if (variant.quantity < item.quantity) {

                return res.json({ status: false, message: `Insufficient stock for ${product.productName}. Only ${variant.quantity} available.` })
            }
        }

  
        const userAddresses = await Address.findOne({ userId });
        const addresses = userAddresses ? userAddresses.address : [];


        const defaultAddress = addresses.find(addr => addr.isDefault) || addresses[0];

        
        const taxRate = 0.18; 
        const tax = Math.round(subtotal * taxRate);
        const shippingFee = subtotal >= 500 ? 0 : 50;
        const total = subtotal + tax + shippingFee;

        const availableCoupons = await Coupon.find({
            isList: true,
            expireOn: { $gt: new Date() },
            minimumPrice: { $lte: subtotal }
        });



        res.render('checkout', {
            user: req.session.user || req.user,
            cartItems,
            addresses,
            defaultAddress,
            subtotal,
            tax,
            shippingFee,
            total,
            totalItems,
            availableCoupons,
            checkoutError: req.session.checkoutError || null,
            title: 'Checkout'
        });

        delete req.session.checkoutError;

    } catch (error) {
        console.error('Error loading checkout:', error);
        res.status(500).render('pageNotFound');
    }
};



// Place order
const placeOrder = async (req, res) => {
    try {
        const userId = req.session.user?._id || req.user?._id;
        const { addressId, paymentMethod, couponCode } = req.body;

        if (!userId) {
            return res.status(401).json({
                success: false,
                message: 'Please login to place order'
            });
        }

        // Validate required fields
        if (!addressId || !paymentMethod) {
            return res.status(400).json({
                success: false,
                message: 'Address and payment method are required'
            });
        }

        // Allow COD and WALLET payments here; Online is handled via Razorpay controller
        const normalizedPaymentMethod = paymentMethod && paymentMethod.toUpperCase();
        if (!['COD', 'WALLET'].includes(normalizedPaymentMethod)) {
            return res.status(400).json({
                success: false,
                message: 'Invalid payment method'
            });
        }

        // Get cart
        const cart = await Cart.findOne({ userId }).populate({
            path: 'items.productId',
            populate: [
                { path: 'category' },
                { path: 'brand' }
            ]
        });
        if (!cart || cart.items.length === 0) {
            return res.status(400).json({
                success: false,
                message: 'Cart is empty'
            });
        }

        // Validate address
        const userAddresses = await Address.findOne({ userId });
        if (!userAddresses) {
            return res.status(400).json({
                success: false,
                message: 'No addresses found'
            });
        }

        const selectedAddress = userAddresses.address.id(addressId);
        if (!selectedAddress) {
            return res.status(400).json({
                success: false,
                message: 'Selected address not found'
            });
        }

        // Validate cart items and calculate totals
        let orderItems = [];
        let subtotal = 0;
        let stockErrors = [];

        for (const item of cart.items) {
            const product = item.productId;

            // Check if product is still available
            if (product.isBlocked || !product.category.isListed || product.status === 'Discontinued') {
                stockErrors.push(`${product.productName} is no longer available`);
                continue;
            }

            const variant = product.variants.find(v => v.storage === item.variantId);
            if (!variant) {
                stockErrors.push(`Selected variant for ${product.productName} is not available`);
                continue;
            }

            // Check stock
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
            return res.status(400).json({
                success: false,
                message: stockErrors.join(', ')
            });
        }

        if (orderItems.length === 0) {
            return res.status(400).json({
                success: false,
                message: 'No valid items in cart'
            });
        }

        // Apply coupon if provided
        let discount = 0;
        let couponDetails = null;

        if (couponCode) {
            const coupon = await Coupon.findOne({
                name: couponCode,
                isList: true,
                expireOn: { $gt: new Date() }
            });

            if (coupon && subtotal >= coupon.minimumPrice) {
                // Check if user already used this coupon
                const existingOrder = await Order.findOne({
                    userId,
                    couponApplied: true,
                    'couponDetails.code': couponCode
                });

                if (!existingOrder) {
                    discount = Math.min(coupon.offerPrice, subtotal);
                    couponDetails = {
                        code: couponCode,
                        discount: discount
                    };
                }
            }
        }

        // Calculate final amounts
        const discountedSubtotal = subtotal - discount;
        const tax = Math.round(discountedSubtotal * 0.18);
        const shippingFee = discountedSubtotal >= 500 ? 0 : 50;
        const finalAmount = discountedSubtotal + tax + shippingFee;

        // Handle payment paths
        if (normalizedPaymentMethod === 'COD') {
            // Create order for COD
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
                paymentMethod: 'COD',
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
                    note: 'Order placed successfully'
                }]
            });
            await order.save();

            // Update product stock immediately for COD to reserve items
            for (const item of orderItems) {
                const product = await Product.findById(item.product);
                if (!product) continue;
                const variantIndex = product.variants.findIndex(v => v.storage === item.variant.storage);
                if (variantIndex !== -1) {
                    product.variants[variantIndex].quantity -= item.quantity;
                    await product.save();
                }
            }

            // Clear cart
            await Cart.findOneAndUpdate({ userId }, { $set: { items: [] } });

            return res.json({ success: true, message: 'Order placed successfully', orderId: order._id });
        }

        if (normalizedPaymentMethod === 'WALLET') {
            // Ensure wallet exists and has sufficient balance
            let wallet = await Wallet.findOne({ userId });
            if (!wallet) {
                wallet = new Wallet({ userId, balance: 0, transactions: [] });
                await wallet.save();
            }

            const needAmount = finalAmount;
            if (wallet.balance < needAmount) {
                return res.status(400).json({ success: false, message: 'Insufficient wallet balance' });
            }

            // Deduct wallet and create order with Completed payment
            wallet.balance -= needAmount;
            wallet.transactions.push({
                type: 'Debit',
                amount: needAmount,
                description: 'Payment for order via wallet',
                status: 'Completed'
            });
            await wallet.save();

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
                paymentMethod: 'Wallet',
                paymentStatus: 'Completed',
                status: 'Processing',
                invoiceDate: new Date(),
                couponApplied: discount > 0,
                couponDetails,
                tax,
                shippingFee,
                statusHistory: [{
                    status: 'Processing',
                    updatedBy: userId,
                    note: 'Wallet payment received'
                }]
            });
            await order.save();

            // Decrement stock
            for (const item of orderItems) {
                const product = await Product.findById(item.product);
                if (!product) continue;
                const variantIndex = product.variants.findIndex(v => v.storage === item.variant.storage);
                if (variantIndex !== -1) {
                    product.variants[variantIndex].quantity -= item.quantity;
                    await product.save();
                }
            }

            // Clear cart
            await Cart.findOneAndUpdate({ userId }, { $set: { items: [] } });

            return res.json({ success: true, message: 'Order placed successfully', orderId: order._id });
        }

    } catch (error) {
        console.error('Error placing order:', error);
        res.status(500).json({
            success: false,
            message: 'Failed to place order'
        });
    }
};

// Load order success page
const loadOrderSuccess = async (req, res) => {
    try {
        const { orderId } = req.params;
        const userId = req.session.user?._id || req.user?._id;

        if (!userId) {
            return res.redirect('/login');
        }

        // Get order details
        const order = await Order.findOne({
            _id: orderId,
            userId
        }).populate('orderItems.product');

        if (!order) {
            return res.redirect('/');
        }

        res.render('orderSuccess', {
            user: req.session.user || req.user,
            order,
            title: 'Order Placed Successfully'
        });

    } catch (error) {
        console.error('Error loading order success:', error);
        res.status(500).render('pageNotFound');
    }
};

// Add new address during checkout
const addCheckoutAddress = async (req, res) => {
    try {
        const userId = req.session.user?._id || req.user?._id;

        if (!userId) {
            return res.status(401).json({
                success: false,
                message: 'Please login to add address'
            });
        }

        const { name, phone, altPhone, addressType, city, landmark, state, isDefault } = req.body;

        // Validate required fields
        if (!name || !phone || !addressType || !city || !landmark || !state) {
            return res.status(400).json({
                success: false,
                message: 'All fields are required'
            });
        }

        // Find or create address document
        let userAddresses = await Address.findOne({ userId });
        if (!userAddresses) {
            userAddresses = new Address({ userId, address: [] });
        }

        // If this is set as default or it's the first address, remove default from other addresses
        const shouldBeDefault = isDefault || userAddresses.address.length === 0;

        if (shouldBeDefault) {
            userAddresses.address.forEach(addr => {
                addr.isDefault = false;
            });
        }

        // Add new address
        const newAddress = {
            name,
            phone,
            altPhone: altPhone || phone,
            addressType,
            city,
            landmark,
            state,
            isDefault: shouldBeDefault
        };

        userAddresses.address.push(newAddress);
        await userAddresses.save();

        // Get the newly added address
        const addedAddress = userAddresses.address[userAddresses.address.length - 1];

        res.json({
            success: true,
            message: 'Address added successfully',
            address: addedAddress
        });

    } catch (error) {
        console.error('Error adding checkout address:', error);
        res.status(500).json({
            success: false,
            message: 'Failed to add address'
        });
    }
};

// Edit address during checkout
const editCheckoutAddress = async (req, res) => {
    try {
        const userId = req.session.user?._id || req.user?._id;
        const { addressId } = req.params;

        if (!userId) {
            return res.status(401).json({
                success: false,
                message: 'Please login to edit address'
            });
        }

        const { name, phone, altPhone, addressType, city, landmark, state, isDefault } = req.body;

        // Validate required fields
        if (!name || !phone || !addressType || !city || !landmark || !state) {
            return res.status(400).json({
                success: false,
                message: 'All fields are required'
            });
        }

        // Find user addresses
        const userAddresses = await Address.findOne({ userId });
        if (!userAddresses) {
            return res.status(404).json({
                success: false,
                message: 'No addresses found'
            });
        }

        const addressIndex = userAddresses.address.findIndex(addr => addr._id.toString() === addressId);
        if (addressIndex === -1) {
            return res.status(404).json({
                success: false,
                message: 'Address not found'
            });
        }

        // If this is set as default, remove default from other addresses
        if (isDefault) {
            userAddresses.address.forEach((addr, index) => {
                if (index !== addressIndex) {
                    addr.isDefault = false;
                }
            });
        }

        // Update address
        userAddresses.address[addressIndex] = {
            ...userAddresses.address[addressIndex]._doc,
            name,
            phone,
            altPhone: altPhone || phone,
            addressType,
            city,
            landmark,
            state,
            isDefault: isDefault || false
        };

        await userAddresses.save();

        res.json({
            success: true,
            message: 'Address updated successfully',
            address: userAddresses.address[addressIndex]
        });

    } catch (error) {
        console.error('Error editing checkout address:', error);
        res.status(500).json({
            success: false,
            message: 'Failed to edit address'
        });
    }
};

module.exports = {
    loadCheckout,
    placeOrder,
    loadOrderSuccess,
    addCheckoutAddress,
    editCheckoutAddress
};