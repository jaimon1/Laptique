import dotenv from 'dotenv';
dotenv.config();
import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import router from './Router/userRoutes/userRoute.js';
import adminRouter from './Router/adminRoutes/adminRoute.js';
import session from 'express-session';
import passport from './config/passport.js';
import { dbConnect } from './config/db.js';
import MongoStore from 'connect-mongo';
import nocache from 'nocache';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();

// Disable caching for development
app.set('etag', false);

dbConnect();
app.use(nocache());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Create separate session stores
const userSessionStore = MongoStore.create({ 
    mongoUrl: process.env.MONGODB_URL,
    collectionName: 'userSessions',
    ttl: 72 * 60 * 60,
    touchAfter: 24 * 3600 // Lazy session update
});

const adminSessionStore = MongoStore.create({ 
    mongoUrl: process.env.MONGODB_URL,
    collectionName: 'adminSessions',
    ttl: 24 * 60 * 60,
    touchAfter: 24 * 3600 // Lazy session update
});

// User session configuration
const userSession = session({
    name: 'user.sid', 
    secret: process.env.SESSION_SECRET,
    resave: false,
    saveUninitialized: false,
    store: userSessionStore,
    cookie: {
        secure: process.env.NODE_ENV === 'production', 
        httpOnly: true, 
        sameSite: 'lax',
        maxAge: 72 * 60 * 60 * 1000,
        path: '/',
        domain: undefined // Explicitly set to undefined for localhost
    },
    rolling: true,
    unset: 'destroy' // Destroy session when unset
});

// Admin session configuration
const adminSession = session({
    name: 'admin.sid',
    secret: process.env.SESSION_ADMIN_SECRET || process.env.SESSION_SECRET,
    resave: false,
    saveUninitialized: false,
    store: adminSessionStore,
    cookie: {
        secure: process.env.NODE_ENV === 'production',
        httpOnly: true, 
        sameSite: 'lax',
        maxAge: 24 * 60 * 60 * 1000,
        path: '/admin', // Admin cookie only valid for /admin routes
        domain: undefined // Explicitly set to undefined for localhost
    },
    rolling: true,
    unset: 'destroy' // Destroy session when unset
});

// Static file serving with proper cache control
app.use(express.static('public', {
    maxAge: 0, // Disable caching during development
    etag: false
}));
app.use('/uploads', express.static(path.join(__dirname, 'public/uploads')));
app.use('/adminCss', express.static(path.join(__dirname, 'public/adminCss'), {
    maxAge: 0,
    etag: false,
    setHeaders: (res, path) => {
        res.setHeader('Content-Type', 'text/css');
    }
}));
app.set('view engine', 'ejs');
app.set('views', [path.join(__dirname, 'views/users'), path.join(__dirname, 'views/admin')]);

// IMPORTANT: Admin routes MUST come before user routes to prevent session conflicts
// Admin routes use their own session middleware
app.use('/admin', adminSession, adminRouter);

// User routes use their own session middleware with passport
app.use('/', userSession, passport.initialize(), passport.session(), router);

const PORT = process.env.PORT || 3003;

app.listen(PORT, () => {
    console.log(`Server Running at http://localhost:${PORT}`);
});