
const User = require('../../models/userSchema');
const Order = require('../../models/orderSchema');
const Address = require('../../models/addressSchema');
const bcrypt = require('bcrypt');
const crypto = require('crypto');
const nodemailer = require('nodemailer');
const loadProfile = async (req, res) => {
    try {
        let { _id } = req.session.user || req.user
        const userData = await User.findById(_id);

        if (!userData) {
            return res.status(404).render('pageNotFound');
        }

        const totalOrders = await Order.countDocuments({ userId: _id });
        const userOrders = await Order.find({ userId: _id }).populate('orderItems.product').sort({ createdOn: -1 }).limit(5);
        const userAddresses = await Address.findOne({ userId: _id });

        res.render('userProfile', {
            user: userData,
            totalOrders,
            orders: userOrders,
            addresses: userAddresses ? userAddresses.address : []
        })
    } catch (error) {
        console.log(error);
        res.status(500).render('pageNotFound');
    }
}

const loadEditProfile = async (req, res) => {
    try {

        let { _id } = req.session.user || req.user
        const userData = await User.findById(_id);
        console.log(userData.profileImage);
        const dateOfBirth = userData.dateOfBirth ? new Date(userData.dateOfBirth) : null;
        
        res.render('editProfile',{ user: userData,dateOfBirth });
    } catch (error) {

    }
}

const editprofile = async (req, res) => {
    try {
        const { _id } = req.session.user || req.user;
        const userId = _id;
        const  orEmail = await User.findOne({_id}); 
        const { firstName, email, phone, dateOfBirth, gender } = req.body;

        if (!firstName || !email || !phone || !dateOfBirth || !gender) {
            console.log("required fields are empty");
            return res.status(400).json({ status: false, message: "Please Fill All Required Fields" });
        }
        const isHasemail = await User.findOne({ email });
        if (isHasemail && orEmail.email != email) {
            return res.status(400).json({ status: false, message: "Email Already Exists" });
        }
        const user = await User.findByIdAndUpdate(userId, {
            name: firstName,
            email: email,
            phone: phone,
            dateOfBirth: dateOfBirth ? new Date(dateOfBirth) : null,
            gender: gender
        });
        setTimeout(() => {
            res.redirect('/profile');
        }, 3000);
        

    } catch (error) {
        console.log(error)
    }
}

const uploadImage = async(req,res)=>{
    try {

        const { _id } = req.session.user || req.user;
        if(!req.file){
            return res.status(400).json({success:false,message:"Uploading Failed"});
        }
        const profileImage = `/uploads/re-images/${req.file.filename}`;

        await User.findByIdAndUpdate(_id,{
            profileImage:profileImage
        });
        res.status(200).json({success:true, message:"User Profile Updated"});
    } catch (error) {
        console.log(error);
        return res.status(500).json({success: false, message:"Internal Server Error"});
    }
}

// Email verification for profile update
const sendEmailVerificationOTP = async (req, res) => {
    try {
        const { email } = req.body;
        const { _id } = req.session.user || req.user;

        // Check if email already exists for another user
        const existingUser = await User.findOne({ email, _id: { $ne: _id } });
        if (existingUser) {
            return res.status(400).json({ success: false, message: "Email already exists" });
        }

        // Generate OTP
        const otp = Math.floor(100000 + Math.random() * 900000).toString();
        
        // Store OTP in session temporarily
        req.session.emailVerificationOTP = {
            otp: otp,
            email: email,
            expires: Date.now() + 10 * 60 * 1000 // 10 minutes
        };

        // Send OTP via email
        const transporter = nodemailer.createTransport({
            service: 'gmail',
            port: 587,
            secure: false,
            requireTLS: true,
            auth: {
                user: process.env.EMAIL_ADDRESS,
                pass: process.env.EMAIL_PASSWORD
            }
        });

        const info = await transporter.sendMail({
            from: process.env.EMAIL_ADDRESS,
            to: email,
            subject: "Email Verification OTP - LapTique",
            text: `Your OTP for email verification is: ${otp}. This OTP will expire in 10 minutes.`,
            html: `
                <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
                    <h2 style="color: #4f7cff;">Email Verification</h2>
                    <p>Your OTP for email verification is:</p>
                    <div style="background: #f8f9fa; padding: 20px; text-align: center; font-size: 24px; font-weight: bold; color: #4f7cff; border-radius: 8px; margin: 20px 0;">
                        ${otp}
                    </div>
                    <p>This OTP will expire in 10 minutes.</p>
                    <p>If you didn't request this verification, please ignore this email.</p>
                </div>
            `
        });

        res.status(200).json({ success: true, message: "OTP sent to your email" });
    } catch (error) {
        console.log(error);
        res.status(500).json({ success: false, message: "Failed to send OTP" });
    }
};

const verifyEmailOTP = async (req, res) => {
    try {
        const { otp, email } = req.body;
        const { _id } = req.session.user || req.user;

        const storedOTP = req.session.emailVerificationOTP;

        if (!storedOTP || storedOTP.email !== email) {
            return res.status(400).json({ success: false, message: "Invalid verification session" });
        }

        if (Date.now() > storedOTP.expires) {
            delete req.session.emailVerificationOTP;
            return res.status(400).json({ success: false, message: "OTP has expired" });
        }

        if (storedOTP.otp !== otp) {
            return res.status(400).json({ success: false, message: "Invalid OTP" });
        }

        // Update user email
        await User.findByIdAndUpdate(_id, { email: email });

        // Clear OTP from session
        delete req.session.emailVerificationOTP;

        res.status(200).json({ success: true, message: "Email verified and updated successfully" });
    } catch (error) {
        console.log(error);
        res.status(500).json({ success: false, message: "Email verification failed" });
    }
};

// Change password functionality
const changePassword = async (req, res) => {
    try {
        const { currentPassword, newPassword } = req.body;
        const { _id } = req.session.user || req.user;

        const user = await User.findById(_id);
        if (!user) {
            return res.status(404).json({ success: false, message: "User not found" });
        }

        // Check if user has a password (not Google user)
        if (!user.password) {
            return res.status(400).json({ success: false, message: "Cannot change password for Google account" });
        }

        // Verify current password
        const isCurrentPasswordValid = await bcrypt.compare(currentPassword, user.password);
        if (!isCurrentPasswordValid) {
            return res.status(400).json({ success: false, message: "Current password is incorrect" });
        }

        // Hash new password
        const saltRounds = 10;
        const hashedNewPassword = await bcrypt.hash(newPassword, saltRounds);

        // Update password
        await User.findByIdAndUpdate(_id, { password: hashedNewPassword });

        res.status(200).json({ success: true, message: "Password changed successfully" });
    } catch (error) {
        console.log(error);
        res.status(500).json({ success: false, message: "Failed to change password" });
    }
};

// Address Management
const getAddresses = async (req, res) => {
    try {
        const { _id } = req.session.user || req.user;
        const userAddresses = await Address.findOne({ userId: _id });
        
        res.status(200).json({ 
            success: true, 
            addresses: userAddresses ? userAddresses.address : [] 
        });
    } catch (error) {
        console.log(error);
        res.status(500).json({ success: false, message: "Failed to fetch addresses" });
    }
};

const addAddress = async (req, res) => {
    try {
        const { _id } = req.session.user || req.user;
        const { addressType, name, city, landmark, state, phone, altPhone } = req.body;

        if (!addressType || !name || !city || !landmark || !state || !phone) {
            return res.status(400).json({ success: false, message: "All required fields must be filled" });
        }

        let userAddress = await Address.findOne({ userId: _id });

        const newAddress = {
            addressType,
            name,
            city,
            landmark,
            state,
            phone,
            altPhone: altPhone || phone
        };

        if (userAddress) {
            userAddress.address.push(newAddress);
            await userAddress.save();
        } else {
            userAddress = new Address({
                userId: _id,
                address: [newAddress]
            });
            await userAddress.save();
        }

        res.status(200).json({ success: true, message: "Address added successfully" });
    } catch (error) {
        console.log(error);
        res.status(500).json({ success: false, message: "Failed to add address" });
    }
};

const editAddress = async (req, res) => {
    try {
        const { _id } = req.session.user || req.user;
        const { addressId } = req.params;
        const { addressType, name, city, landmark, state, phone, altPhone } = req.body;

        if (!addressType || !name || !city || !landmark || !state || !phone) {
            return res.status(400).json({ success: false, message: "All required fields must be filled" });
        }

        const userAddress = await Address.findOne({ userId: _id });
        if (!userAddress) {
            return res.status(404).json({ success: false, message: "Address not found" });
        }

        const addressIndex = userAddress.address.findIndex(addr => addr._id.toString() === addressId);
        if (addressIndex === -1) {
            return res.status(404).json({ success: false, message: "Address not found" });
        }

        userAddress.address[addressIndex] = {
            ...userAddress.address[addressIndex]._doc,
            addressType,
            name,
            city,
            landmark,
            state,
            phone,
            altPhone: altPhone || phone
        };

        await userAddress.save();

        res.status(200).json({ success: true, message: "Address updated successfully" });
    } catch (error) {
        console.log(error);
        res.status(500).json({ success: false, message: "Failed to update address" });
    }
};

const deleteAddress = async (req, res) => {
    try {
        const { _id } = req.session.user || req.user;
        const { addressId } = req.params;

        const userAddress = await Address.findOne({ userId: _id });
        if (!userAddress) {
            return res.status(404).json({ success: false, message: "Address not found" });
        }

        userAddress.address = userAddress.address.filter(addr => addr._id.toString() !== addressId);
        await userAddress.save();

        res.status(200).json({ success: true, message: "Address deleted successfully" });
    } catch (error) {
        console.log(error);
        res.status(500).json({ success: false, message: "Failed to delete address" });
    }
};

// Get order details
const getOrderDetails = async (req, res) => {
    try {
        const { orderId } = req.params;
        const { _id } = req.session.user || req.user;

        const order = await Order.findOne({ _id: orderId, userId: _id })
            .populate('orderItems.product');

        if (!order) {
            return res.status(404).render('pageNotFound');
        }

        res.render('orderDetails', {
            user: req.session.user || req.user,
            order,
            title: 'Order Details'
        });
    } catch (error) {
        console.log(error);
        res.status(500).render('pageNotFound');
    }
};

// Cancel order functionality
const cancelOrder = async (req, res) => {
    try {
        const { orderId } = req.params;
        const { reason } = req.body;
        const { _id } = req.session.user || req.user;

        const order = await Order.findOne({ _id: orderId, userId: _id });
        if (!order) {
            return res.status(404).json({ success: false, message: "Order not found" });
        }

        if (order.status === 'Delivered' || order.status === 'cancelled') {
            return res.status(400).json({ success: false, message: "Cannot cancel this order" });
        }

        await Order.findByIdAndUpdate(orderId, { 
            status: 'cancelled',
            cancelReason: reason,
            cancelledAt: new Date()
        });

        res.status(200).json({ success: true, message: "Order cancelled successfully" });
    } catch (error) {
        console.log(error);
        res.status(500).json({ success: false, message: "Failed to cancel order" });
    }
};

module.exports = {
    loadProfile,
    loadEditProfile,
    editprofile,
    uploadImage,
    sendEmailVerificationOTP,
    verifyEmailOTP,
    changePassword,
    getAddresses,
    addAddress,
    editAddress,
    deleteAddress,
    getOrderDetails,
    cancelOrder
}