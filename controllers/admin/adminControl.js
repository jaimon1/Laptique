import User from '../../models/userSchema.js';
import mongoose from 'mongoose';
import bcrypt from 'bcrypt';



const loadLogin = (req, res) => {
    if (req.session.admin) {
        res.redirect('/admin');
    } else {
        res.render('adminLogin', { msg: null });
    }
}

const registerLogin = async (req, res) => {
    try {
        const { email, password } = req.body;
        
        if (!email || !password) {
            return res.render('adminLogin', { msg: 'Email and password are required' });
        }

        const user = await User.findOne({ email, isAdmin: true });
        
        if (!user) {
            return res.render('adminLogin', { msg: 'Invalid email or password' });
        }

        const comparePassword = await bcrypt.compare(password, user.password);
        
        if (comparePassword) {
            // Regenerate session to prevent session fixation attacks
            req.session.regenerate((err) => {
                if (err) {
                    console.error('Admin session regeneration error:', err);
                    return res.render('adminLogin', { msg: 'Login failed. Please try again.' });
                }
                
                // Set admin in the new session
                req.session.admin = user._id;
                
                // Save session explicitly before redirect
                req.session.save((err) => {
                    if (err) {
                        console.error('Admin session save error:', err);
                        return res.render('adminLogin', { msg: 'Login failed. Please try again.' });
                    }
                    return res.redirect('/admin');
                });
            });
        } else {
            return res.render('adminLogin', { msg: 'Invalid email or password' });
        }
    } catch (error) {
        console.error('Admin Login Error:', error);
        res.render('adminLogin', { msg: 'An error occurred during login' });
    }
}

const dashboard = (req, res) => {
    try {
        if (req.session.admin) {
            return res.render('dashboard');
        }
        return res.redirect('/admin/login');
    } catch (error) {
        res.redirect('/pageError');
    }
}

const pageError = (req, res) => {
    res.render('pageNotFound')
}

const logoutPage = (req, res) => {
    try {
        console.log('Admin logout initiated');
        console.log('Admin session before destroy:', req.session.admin);
        
        // Destroy only the admin session
        req.session.destroy((err) => {
            if (err) {
                console.log("An Error Occurred While Admin Logout:", err);
                return res.redirect("/admin/pageError");
            }
            
            console.log('Admin session destroyed successfully');
            
            // Clear ONLY the admin cookie with the correct path
            res.clearCookie('admin.sid', { 
                path: '/admin' // Must match the cookie path set in Server.js
            });
            
            console.log('Admin cookie cleared');
            res.redirect('/admin/login');
        });
    } catch (error) {
        console.log("Admin logout error:", error);
        res.redirect('/admin/pageError');
    }
}

const loadOffersPage = (req, res) => {
    try {
        if (req.session.admin) {
            return res.render('offers');
        }
        return res.redirect('/admin/login');
    } catch (error) {
        res.redirect('/admin/pageError');
    }
}

export {
    loadLogin,
    registerLogin,
    dashboard,
    pageError,
    logoutPage,
    loadOffersPage
}
