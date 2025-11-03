import Coupon from '../../models/couponSchema.js';


const loadCoupon = async (req, res) => {
    try {

        let { page = 1, search = "" } = req.query;
        page = parseInt(page);

        const limit = 5; // coupons per page
        const query = {};

        // Search by code or discount type (case insensitive)
        if (search.trim() !== "") {
            query.$or = [
                { code: { $regex: search, $options: "i" } },
                { discountType: { $regex: search, $options: "i" } }
            ];
        }

        // Count total for pagination
        const totalCoupons = await Coupon.countDocuments(query);

        // Fetch coupons
        const couponData = await Coupon.find(query)
            .sort({ createdOn: -1 })
            .skip((page - 1) * limit)
            .limit(limit)
            .lean();

        // Render the EJS page
        res.render("coupon", {
            couponData,
            currentPage: page,
            totalPages: Math.ceil(totalCoupons / limit),
            search
        });
    } catch (error) {
        console.error("Error loading coupons:", error);
        res.status(500).send("Internal Server Error");
    }
}

const addCoupon = async (req, res) => {
    try {
        res.render('AddCoupon');
    } catch (error) {
        console.log(error);
        res.redirect('/admin/pageError');
    }
}

const createCoupon = async (req, res) => {
    try {
        const {
            name,
            description,
            expireOn,
            discountType,
            discountValue,
            minimumPrice,
            usageLimit,
        } = req.body;

        if (!name || !expireOn || !discountType || !discountValue || !minimumPrice) {
            return res.status(400).json({ success: false, message: "All required fields must be filled." });
        }


        if (!["percentage", "fixed"].includes(discountType)) {
            return res.status(400).json({ success: false, message: "Invalid discount type. Must be 'percentage' or 'fixed'." });
        }


        if (discountValue <= 0 || minimumPrice <= 0) {
            return res.status(400).json({ success: false, message: "Discount value and minimum price must be greater than zero." });
        }

        if (usageLimit && usageLimit <= 0) {
            return res.status(400).json({ success: false, message: "Usage limit must be at least 1." });
        }


        const currentDate = new Date();
        const expiryDate = new Date(expireOn);

        if (expiryDate <= currentDate) {
            return res.status(400).json({ success: false, message: "Expiry date must be in the future." });
        }


        const existingCoupon = await Coupon.findOne({ name: name.toUpperCase() });
        if (existingCoupon) {
            return res.status(400).json({ success: false, message: "Coupon code already exists." });
        }


        const newCoupon = new Coupon({
            name: name.toUpperCase().trim(),
            description,
            expireOn: expiryDate,
            discountType,
            discountValue,
            minimumPrice,
            usageLimit: usageLimit || 1
        });

        await newCoupon.save();

        return res.status(201).json({
            success: true,
            message: "Coupon created successfully!",
            coupon: newCoupon,
        });

    } catch (error) {
        console.error("Error creating coupon:", error);
        return res.status(500).json({ success: false, message: "Internal Server Error" });
    }
};



// Load edit coupon page
const loadEditCoupon = async (req, res) => {
    try {
        const { id } = req.params;
        const coupon = await Coupon.findById(id);

        if (!coupon) {
            return res.redirect('/admin/loadCoupon');
        }

        res.render('EditCoupon', { coupon });
    } catch (error) {
        console.error('Error loading edit coupon:', error);
        res.redirect('/admin/pageError');
    }
};

// Update coupon
const updateCoupon = async (req, res) => {
    try {
        const { id } = req.params;
        const {
            expireOn,
            discountType,
            discountValue,
            minimumPrice,
            usageLimit,
            description,
            isActive
        } = req.body;

        // Validation
        if (!expireOn || !discountType || !discountValue || !minimumPrice) {
            return res.status(400).json({
                success: false,
                message: "All required fields must be filled."
            });
        }

        if (!["percentage", "fixed"].includes(discountType)) {
            return res.status(400).json({
                success: false,
                message: "Invalid discount type."
            });
        }

        if (discountValue <= 0 || minimumPrice <= 0) {
            return res.status(400).json({
                success: false,
                message: "Discount value and minimum price must be greater than zero."
            });
        }

        if (discountType === 'percentage' && discountValue > 100) {
            return res.status(400).json({
                success: false,
                message: "Percentage discount cannot exceed 100%."
            });
        }

        const expiryDate = new Date(expireOn);
        const currentDate = new Date();
        currentDate.setHours(0, 0, 0, 0);

        if (expiryDate <= currentDate) {
            return res.status(400).json({
                success: false,
                message: "Expiry date must be in the future."
            });
        }

        // Update coupon
        const updatedCoupon = await Coupon.findByIdAndUpdate(
            id,
            {
                expireOn: expiryDate,
                discountType,
                discountValue,
                minimumPrice,
                usageLimit: usageLimit || 1,
                description: description || '',
                isActive: isActive === true || isActive === 'true'
            },
            { new: true }
        );

        if (!updatedCoupon) {
            return res.status(404).json({
                success: false,
                message: "Coupon not found."
            });
        }

        return res.status(200).json({
            success: true,
            message: "Coupon updated successfully!",
            coupon: updatedCoupon
        });

    } catch (error) {
        console.error("Error updating coupon:", error);
        return res.status(500).json({
            success: false,
            message: "Internal Server Error"
        });
    }
};

// Toggle coupon status (Active/Inactive)
const toggleCouponStatus = async (req, res) => {
    try {
        const { id } = req.params;
        const { isActive } = req.body;

        const coupon = await Coupon.findById(id);

        if (!coupon) {
            return res.status(404).json({
                success: false,
                message: "Coupon not found."
            });
        }

        // Check if coupon is expired
        if (new Date(coupon.expireOn) < new Date()) {
            return res.status(400).json({
                success: false,
                message: "Cannot activate an expired coupon."
            });
        }

        // Update status
        coupon.isActive = isActive;
        await coupon.save();

        return res.status(200).json({
            success: true,
            message: `Coupon ${isActive ? 'activated' : 'deactivated'} successfully!`
        });

    } catch (error) {
        console.error("Error toggling coupon status:", error);
        return res.status(500).json({
            success: false,
            message: "Internal Server Error"
        });
    }
};

// Delete coupon
const deleteCoupon = async (req, res) => {
    try {
        const { id } = req.params;

        const coupon = await Coupon.findById(id);

        if (!coupon) {
            return res.status(404).json({
                success: false,
                message: "Coupon not found."
            });
        }

        // Check if coupon has been used
        if (coupon.usersUsed && coupon.usersUsed.length > 0) {
            return res.status(400).json({
                success: false,
                message: "Cannot delete coupon that has been used by customers."
            });
        }

        await Coupon.findByIdAndDelete(id);

        return res.status(200).json({
            success: true,
            message: "Coupon deleted successfully!"
        });

    } catch (error) {
        console.error("Error deleting coupon:", error);
        return res.status(500).json({
            success: false,
            message: "Internal Server Error"
        });
    }
};

export {
    loadCoupon,
    createCoupon,
    addCoupon,
    loadEditCoupon,
    updateCoupon,
    toggleCouponStatus,
    deleteCoupon
}