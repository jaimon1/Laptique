const Wishlist = require('../../models/wishlistSchema');
const Product = require('../../models/productSchema');
const Category = require('../../models/categorySchema');
const Cart = require('../../models/cartSchema');

// Load wishlist page
const loadWishlist = async (req, res) => {
    try {
        const userId = req.session.user?._id || req.user?._id;

        const wishlist = await Wishlist.findOne({ userId }).populate({
            path: 'product.productId',
            populate: [
                { path: 'category' },
                { path: 'brand' }
            ]
        });

        let wishlistItems = [];

        if (wishlist && wishlist.product.length > 0) {
            // Filter out items with blocked/unlisted products or categories
            wishlistItems = wishlist.product.filter(item => {
                const product = item.productId;
                return product && 
                       !product.isBlocked && 
                       product.category && 
                       product.category.isListed &&
                       product.status !== 'Discontinued';
            });

            // Add additional product information
            wishlistItems = wishlistItems.map(item => {
                const product = item.productId;
                const minPrice = Math.min(...product.variants.map(v => v.salePrice));
                const maxPrice = Math.max(...product.variants.map(v => v.salePrice));
                const hasDiscount = product.variants.some(v => v.regularPrice > v.salePrice);
                const totalStock = product.variants.reduce((sum, v) => sum + v.quantity, 0);

                return {
                    ...item.toObject(),
                    minPrice,
                    maxPrice,
                    hasDiscount,
                    totalStock,
                    inStock: totalStock > 0
                };
            });

            // Update wishlist if items were filtered out
            const needsUpdate = wishlist.product.length !== wishlistItems.length;
            if (needsUpdate) {
                wishlist.product = wishlistItems;
                await wishlist.save();
            }
        }

        res.render('wishlist', {
            user: req.session.user || req.user,
            wishlistItems,
            totalItems: wishlistItems.length,
            title: 'My Wishlist'
        });

    } catch (error) {
        console.error('Error loading wishlist:', error);
        res.status(500).render('pageNotFound');
    }
};

// Add product to wishlist
const addToWishlist = async (req, res) => {
    try {
        const userId = req.session.user?._id || req.user?._id;
        
        if (!userId) {
            return res.status(401).json({ 
                success: false, 
                message: 'Please login to add items to wishlist',
                redirect: '/login'
            });
        }

        const { productId } = req.body;

        if (!productId) {
            return res.status(400).json({ 
                success: false, 
                message: 'Product ID is required' 
            });
        }

        // Validate product and category
        const product = await Product.findById(productId).populate('category');
        
        if (!product) {
            return res.status(404).json({ 
                success: false, 
                message: 'Product not found' 
            });
        }

        if (product.isBlocked) {
            return res.status(400).json({ 
                success: false, 
                message: 'This product is currently unavailable' 
            });
        }

        if (!product.category.isListed) {
            return res.status(400).json({ 
                success: false, 
                message: 'This product category is currently unavailable' 
            });
        }

        if (product.status === 'Discontinued') {
            return res.status(400).json({ 
                success: false, 
                message: 'This product has been discontinued' 
            });
        }

        // Find or create wishlist
        let wishlist = await Wishlist.findOne({ userId });
        if (!wishlist) {
            wishlist = new Wishlist({ userId, product: [] });
        }

        // Check if product already exists in wishlist
        const existingItemIndex = wishlist.product.findIndex(
            item => item.productId.toString() === productId
        );

        if (existingItemIndex > -1) {
            return res.status(400).json({ 
                success: false, 
                message: 'Product is already in your wishlist' 
            });
        }

        // Add new item to wishlist
        wishlist.product.push({
            productId,
            addOn: new Date()
        });

        await wishlist.save();

        // Get updated wishlist count
        const wishlistCount = wishlist.product.length;

        res.json({ 
            success: true, 
            message: 'Product added to wishlist successfully',
            wishlistCount
        });

    } catch (error) {
        console.error('Error adding to wishlist:', error);
        res.status(500).json({ 
            success: false, 
            message: 'Failed to add product to wishlist' 
        });
    }
};

// Remove item from wishlist
const removeFromWishlist = async (req, res) => {
    try {
        const userId = req.session.user?._id || req.user?._id;
        
        if (!userId) {
            return res.status(401).json({ 
                success: false, 
                message: 'Please login to remove items from wishlist' 
            });
        }

        const { productId } = req.body;

        const wishlist = await Wishlist.findOne({ userId });
        if (!wishlist) {
            return res.status(404).json({ 
                success: false, 
                message: 'Wishlist not found' 
            });
        }

        // Remove the item
        wishlist.product = wishlist.product.filter(
            item => item.productId.toString() !== productId
        );

        await wishlist.save();

        // Get updated wishlist count
        const wishlistCount = wishlist.product.length;

        res.json({ 
            success: true, 
            message: 'Item removed from wishlist',
            wishlistCount
        });

    } catch (error) {
        console.error('Error removing from wishlist:', error);
        res.status(500).json({ 
            success: false, 
            message: 'Failed to remove item from wishlist' 
        });
    }
};

// Move item from wishlist to cart
const moveToCart = async (req, res) => {
    try {
        const userId = req.session.user?._id || req.user?._id;
        
        if (!userId) {
            return res.status(401).json({ 
                success: false, 
                message: 'Please login to move items to cart' 
            });
        }

        const { productId, variantId } = req.body;

        if (!productId || !variantId) {
            return res.status(400).json({ 
                success: false, 
                message: 'Product ID and variant are required' 
            });
        }

        // Validate product
        const product = await Product.findById(productId).populate('category');
        
        if (!product || product.isBlocked || !product.category.isListed) {
            return res.status(400).json({ 
                success: false, 
                message: 'Product is no longer available' 
            });
        }

        // Find the specific variant
        const variant = product.variants.find(v => v.storage === variantId);
        if (!variant || variant.quantity < 1) {
            return res.status(400).json({ 
                success: false, 
                message: 'Selected variant is out of stock' 
            });
        }

        // Find or create cart
        let cart = await Cart.findOne({ userId });
        if (!cart) {
            cart = new Cart({ userId, items: [] });
        }

        // Check if product already exists in cart
        const existingItemIndex = cart.items.findIndex(
            item => item.productId.toString() === productId && item.variantId === variantId
        );

        if (existingItemIndex > -1) {
            // Update existing item
            const existingItem = cart.items[existingItemIndex];
            const newQuantity = existingItem.quantity + 1;
            const maxQuantity = Math.min(variant.quantity, 5);

            if (newQuantity > maxQuantity) {
                return res.status(400).json({ 
                    success: false, 
                    message: `Maximum ${maxQuantity} items allowed per product` 
                });
            }

            existingItem.quantity = newQuantity;
            existingItem.totalPrice = newQuantity * variant.salePrice;
        } else {
            // Add new item
            cart.items.push({
                productId,
                variantId,
                quantity: 1,
                price: variant.salePrice,
                totalPrice: variant.salePrice
            });
        }

        await cart.save();

        // Remove from wishlist
        await Wishlist.updateOne(
            { userId },
            { $pull: { product: { productId } } }
        );

        // Get updated counts
        const cartCount = cart.items.reduce((total, item) => total + item.quantity, 0);
        const updatedWishlist = await Wishlist.findOne({ userId });
        const wishlistCount = updatedWishlist ? updatedWishlist.product.length : 0;

        res.json({ 
            success: true, 
            message: 'Item moved to cart successfully',
            cartCount,
            wishlistCount
        });

    } catch (error) {
        console.error('Error moving to cart:', error);
        res.status(500).json({ 
            success: false, 
            message: 'Failed to move item to cart' 
        });
    }
};

// Clear entire wishlist
const clearWishlist = async (req, res) => {
    try {
        const userId = req.session.user?._id || req.user?._id;
        
        if (!userId) {
            return res.status(401).json({ 
                success: false, 
                message: 'Please login to clear wishlist' 
            });
        }

        await Wishlist.findOneAndUpdate(
            { userId },
            { $set: { product: [] } },
            { upsert: true }
        );

        res.json({ 
            success: true, 
            message: 'Wishlist cleared successfully' 
        });

    } catch (error) {
        console.error('Error clearing wishlist:', error);
        res.status(500).json({ 
            success: false, 
            message: 'Failed to clear wishlist' 
        });
    }
};

// Get wishlist count for header
const getWishlistCount = async (req, res) => {
    try {
        const userId = req.session.user?._id || req.user?._id;
        
        if (!userId) {
            return res.json({ wishlistCount: 0 });
        }

        const wishlist = await Wishlist.findOne({ userId });
        const wishlistCount = wishlist ? wishlist.product.length : 0;

        res.json({ wishlistCount });

    } catch (error) {
        console.error('Error getting wishlist count:', error);
        res.json({ wishlistCount: 0 });
    }
};

module.exports = {
    loadWishlist,
    addToWishlist,
    removeFromWishlist,
    moveToCart,
    clearWishlist,
    getWishlistCount
};