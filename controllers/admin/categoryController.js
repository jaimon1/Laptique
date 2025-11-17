import Category from '../../models/categorySchema.js';
import Product from '../../models/productSchema.js';

const categoryInfo = async (req, res) => {
    try {
        let page = Number(req.query.page) || 1;
        let limit = 8;
        let skip = (page - 1) * limit;
        let search = req.query.search || '';

        let categoryData = await Category.find({
            $or: [
                { slug: { $regex: ".*" + search + ".*", $options: "i" } },
                { name: { $regex: ".*" + search + ".*", $options: "i" } }
            ]
        })
            .sort({ createdAt: -1 })
            .skip(skip)
            .limit(limit)
            .exec();

        let totalCategories = await Category.countDocuments({
            $or: [
                { slug: { $regex: ".*" + search + ".*", $options: "i" } },
                { name: { $regex: ".*" + search + ".*", $options: "i" } }
            ]
        });
        let totalPages = Math.ceil(totalCategories / limit);
        res.render('category', {
            cat: categoryData,
            currentPage: page,
            totalPages: totalPages,
            totalCategories: totalCategories,
            search
        })

    } catch (error) {
        console.log(error);
        res.redirect('/admin/pageError');
    }
}

const loadCategory = async (req, res) => {
    try {
        const id = req.query.id;
        let category = null
        if (id) {
            category = await Category.findById(id)
        }
        res.render('addCategory', { category });
    } catch (error) {
        res.redirect('/admin/pageError')
    }
}

const addCategory = async (req, res) => {

    const { id, categoryName, description } = req.body;
    console.log(id, categoryName, description)
    try {
        if (id) {
            let isHas = await Category.findOne({ name: categoryName });
            if (isHas) {
                return res.status(400).json({ message: 'Category Already Exists' });
            }
            await Category.findByIdAndUpdate(id, { name: categoryName, description: description }, { new: true });
            return res.json({ message: "Category Updated Successfully" });
        }

        let validResponce = await Category.findOne({ name: categoryName });
        if (validResponce) {
            return res.status(400).json({ message: 'Category Already Exists' });
        }
        const newCategory = new Category({ name: categoryName,description: description });
        await newCategory.save();
        return res.json({ message: "category Added Successfully" });

    } catch (error) {
        return res.status(500).json({ error: "Internal Server Error" });
    }

}

const listCategory = async (req, res) => {
    try {
        const id = req.query.id;
        const page = req.query.page || 1;
        await Category.updateOne({ _id: id }, { $set: { isListed: false } });
        res.redirect(`/admin/category?page=${page}&status=success&action=unlisted`);
    } catch (error) {
        res.redirect('/admin/pageError');
    }
}

const unlistCategory = async (req, res) => {
    try {
        const page = req.query.page || 1;
        const id = req.query.id;
        await Category.updateOne({ _id: id }, { $set: { isListed: true } });
        res.redirect(`/admin/category?page=${page}&status=success&action=listed`);
    } catch (error) {
        console.log(error)
        res.redirect('/admin/pageError');
    }
}

const deleteCategory = async (req, res) => {
    try {
        const id = req.query.id;
        const page = req.query.page || 1;
        await Category.deleteOne({ _id: id });
        res.redirect(`/admin/category?page=${page}&status=success&action=deleted`);
    } catch (error) {
        res.redirect('/admin/pageError');
    }
}
const addCategoryOffer = async (req, res) => {
    try {
        const { categoryId, percentage } = req.body;
        
        if (!categoryId || percentage === undefined) {
            return res.status(400).json({ status: false, message: 'Category ID and percentage are required' });
        }
        
        const offerPercentage = parseInt(percentage);
        if (offerPercentage < 1 || offerPercentage > 90) {
            return res.status(400).json({ status: false, message: 'Offer percentage must be between 1 and 90' });
        }

        const category = await Category.findById(categoryId);
        if (!category) {
            return res.status(404).json({ status: false, message: "Category not found" });
        }
        
        // Update category offer
        category.categoryOffer = offerPercentage;
        await category.save();
        
        // Update all products in this category
        const products = await Product.find({ category: categoryId });
        
        for (const product of products) {
            // Calculate best offer (product offer vs category offer)
            const bestOffer = Math.max(product.productOffer || 0, offerPercentage);
            
            // Update sale prices for all variants
            product.variants.forEach(variant => {
                const discount = (variant.regularPrice * bestOffer) / 100;
                variant.salePrice = Math.round(variant.regularPrice - discount);
            });
            
            await product.save();
        }
        
        res.json({ 
            status: true, 
            message: `Category offer of ${offerPercentage}% applied to ${products.length} products` 
        });
    } catch (error) {
        console.error('Error adding category offer:', error);
        res.status(500).json({ status: false, message: 'Internal server error' });
    }
}

const removeCategoryOffer = async (req, res) => {
    try {
        const { categoryId } = req.body;
        
        const category = await Category.findById(categoryId);
        if (!category) {
            return res.status(404).json({ status: false, message: 'Category not found' });
        }
        
        // Remove category offer
        category.categoryOffer = 0;
        await category.save();
        
        // Update all products in this category
        const products = await Product.find({ category: categoryId });
        
        for (const product of products) {
            // Recalculate with product offer only
            const productOffer = product.productOffer || 0;
            
            product.variants.forEach(variant => {
                if (productOffer > 0) {
                    const discount = (variant.regularPrice * productOffer) / 100;
                    variant.salePrice = Math.round(variant.regularPrice - discount);
                } else {
                    variant.salePrice = variant.regularPrice;
                }
            });
            
            await product.save();
        }
        
        res.json({ 
            status: true, 
            message: `Category offer removed from ${products.length} products` 
        });
    } catch (error) {
        console.error('Error removing category offer:', error);
        res.status(500).json({ status: false, message: 'Internal server error' });
    }
}

const getCategoriesForOffers = async (req, res) => {
    try {
        const search = req.query.search || '';
        const page = parseInt(req.query.page) || 1;
        const limit = parseInt(req.query.limit) || 10;
        const skip = (page - 1) * limit;

        const query = search ? {
            name: { $regex: search, $options: 'i' }
        } : {};

        const totalCategories = await Category.countDocuments(query);
        const totalPages = Math.ceil(totalCategories / limit);

        const categories = await Category.find(query)
            .sort({ createdAt: -1 })
            .skip(skip)
            .limit(limit);
        
        // Get product count for each category
        const categoriesWithCount = await Promise.all(categories.map(async (category) => {
            const productCount = await Product.countDocuments({ category: category._id });
            return {
                ...category.toObject(),
                productCount
            };
        }));

        res.json({ 
            success: true, 
            categories: categoriesWithCount,
            pagination: {
                currentPage: page,
                totalPages,
                totalCategories,
                hasNextPage: page < totalPages,
                hasPrevPage: page > 1
            }
        });
    } catch (error) {
        console.error('Error fetching categories for offers:', error);
        res.status(500).json({ success: false, message: 'Failed to fetch categories' });
    }
};

export {
    categoryInfo,
    addCategory,
    loadCategory,
    listCategory,
    unlistCategory,
    deleteCategory,
    addCategoryOffer,
    removeCategoryOffer,
    getCategoriesForOffers
}