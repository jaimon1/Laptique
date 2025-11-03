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

dbConnect();
app.use(nocache());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(session({
    secret: process.env.SESSION_SECRET,
    resave: false,
    saveUninitialized: false,
    store: MongoStore.create({ mongoUrl: process.env.MONGODB_URL }),
    cookie: {
        secure: false,
        httpOnly: true,
        maxAge: 72 * 60 * 60 * 1000
    }
}))
app.use(passport.initialize());
app.use(passport.session());
app.use(express.static('public'));
app.use('/uploads', express.static(path.join(__dirname, 'public/uploads')));
app.set('view engine', 'ejs');
app.set('views', [path.join(__dirname, 'views/users'), path.join(__dirname, 'views/admin')]);
app.use(express.static(path.join(__dirname, "public")));

app.use('/', router);
app.use('/admin', adminRouter);

const PORT = process.env.PORT || 3003;

app.listen(PORT, () => {
    console.log(`Server Running at http://localhost:${PORT}`);
});