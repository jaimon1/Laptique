const Coupon = require('../../models/couponSchema');


const loadCoupon = async (req, res) => {
    try {
        console.log("hello world");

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



module.exports = {
    loadCoupon,
    createCoupon
}