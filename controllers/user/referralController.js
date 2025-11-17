import User from '../../models/userSchema.js';
import Coupon from '../../models/couponSchema.js';

// Generate unique referral code
function generateReferralCode(name) {
    const prefix = name.substring(0, 3).toUpperCase();
    const random = Math.random().toString(36).substring(2, 8).toUpperCase();
    return `${prefix}${random}`;
}

// Generate unique coupon for referrer
async function generateReferralCoupon(userId, referredUserName) {
    try {
        const couponCode = `REF${Math.random().toString(36).substring(2, 10).toUpperCase()}`;
        const expiryDate = new Date();
        expiryDate.setDate(expiryDate.getDate() + 30); // 30 days validity

        const newCoupon = new Coupon({
            name: couponCode,
            description: `Referral reward for inviting ${referredUserName}`,
            createdOn: new Date(),
            expireOn: expiryDate,
            discountType: 'fixed',
            discountValue: 100, // ₹100 discount
            minimumPrice: 500, // Minimum order ₹500
            isActive: true,
            usageLimit: 1,
            usersUsed: []
        });

        await newCoupon.save();
        return couponCode;
    } catch (error) {
        console.error('Error generating referral coupon:', error);
        return null;
    }
}

// Get referral data for profile
const getReferralData = async (req, res) => {
    try {
        const userId = req.session.user?._id || req.user?._id;
        
        if (!userId) {
            return res.status(401).json({ success: false, message: 'Please login' });
        }

        const user = await User.findById(userId).populate('referrals.userId', 'name email createdOn');
        
        if (!user) {
            return res.status(404).json({ success: false, message: 'User not found' });
        }

        // Generate referral code if not exists
        if (!user.referralCode) {
            user.referralCode = generateReferralCode(user.name);
            await user.save();
        }

        const referralLink = `${req.protocol}://${req.get('host')}/register?ref=${user.referralCode}`;

        res.json({
            success: true,
            referralCode: user.referralCode,
            referralLink,
            totalReferrals: user.referrals?.length || 0,
            referrals: user.referrals || []
        });

    } catch (error) {
        console.error('Error getting referral data:', error);
        res.status(500).json({ success: false, message: 'Failed to load referral data' });
    }
};

// Load referral history page
const loadReferralHistory = async (req, res) => {
    try {
        const userId = req.session.user?._id || req.user?._id;
        
        if (!userId) {
            return res.redirect('/login');
        }

        const user = await User.findById(userId).populate('referrals.userId', 'name email createdOn');
        
        if (!user) {
            return res.redirect('/');
        }

        // Generate referral code if not exists
        if (!user.referralCode) {
            user.referralCode = generateReferralCode(user.name);
            await user.save();
        }

        const referralLink = `${req.protocol}://${req.get('host')}/register?ref=${user.referralCode}`;

        // Get coupons earned from referrals
        const referralCoupons = await Coupon.find({
            description: { $regex: /Referral reward/i },
            usersUsed: { $elemMatch: { userId: userId } }
        }).sort({ createdOn: -1 });

        res.render('referralHistory', {
            user: req.session.user || req.user,
            referralCode: user.referralCode,
            referralLink,
            referrals: user.referrals || [],
            totalReferrals: user.referrals?.length || 0,
            referralCoupons: referralCoupons || [],
            title: 'Referral History'
        });

    } catch (error) {
        console.error('Error loading referral history:', error);
        res.status(500).render('pageNotFound');
    }
};

// Process referral reward (called when referred user completes first order or registration)
const processReferralReward = async (req, res) => {
    try {
        const { referredUserId } = req.body;
        
        const referredUser = await User.findById(referredUserId);
        if (!referredUser || !referredUser.referredBy) {
            return res.status(400).json({ success: false, message: 'No referrer found' });
        }

        const referrer = await User.findById(referredUser.referredBy);
        if (!referrer) {
            return res.status(404).json({ success: false, message: 'Referrer not found' });
        }

        // Check if reward already given
        const referralEntry = referrer.referrals.find(
            ref => ref.userId.toString() === referredUserId.toString()
        );

        if (referralEntry && referralEntry.rewardGiven) {
            return res.status(400).json({ success: false, message: 'Reward already given' });
        }

        // Generate coupon for referrer
        const couponCode = await generateReferralCoupon(referrer._id, referredUser.name);
        
        if (!couponCode) {
            return res.status(500).json({ success: false, message: 'Failed to generate coupon' });
        }

        // Update referral entry to mark reward as given
        await User.findOneAndUpdate(
            { _id: referrer._id, 'referrals.userId': referredUserId },
            { $set: { 'referrals.$.rewardGiven': true } }
        );

        res.json({
            success: true,
            message: 'Referral reward processed successfully',
            couponCode
        });

    } catch (error) {
        console.error('Error processing referral reward:', error);
        res.status(500).json({ success: false, message: 'Failed to process referral reward' });
    }
};

export {
    getReferralData,
    loadReferralHistory,
    generateReferralCode,
    processReferralReward
};
