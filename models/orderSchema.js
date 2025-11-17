import mongoose from 'mongoose';
import { v4 as uuidv4 } from 'uuid';

const { Schema } = mongoose;

const orderSchema = new Schema({
    orderId: {
        type: String,
        unique: true,
        required: true,
        default: function() {
            return 'ORD' + Date.now() + Math.random().toString(36).substr(2, 5).toUpperCase();
        }
    },
    userId: {
        type: Schema.Types.ObjectId,
        ref: "User",
        required: true
    },
    orderItems: [{
        product: {
            type: Schema.Types.ObjectId,
            ref: "Product",
            required: true
        },
        quantity: {
            type: Number,
            required: true
        },
        price: {
            type: Number,
            default: 0
        },
        variant: {
            storage: String,
            color: String
        },
        status: {
            type: String,
            enum: ["Active", "Cancelled", "Returned"],
            default: "Active"
        },
        cancelReason: {
            type: String,
            default: null
        },
        returnReason: {
            type: String,
            default: null
        },
        returnStatus: {
            type: String,
            enum: ["None", "Requested", "Approved", "Rejected", "Completed"],
            default: "None"
        }
    }],
    totalPrice: {
        type: Number,
        required: true
    },
    discount: {
        type: Number,
        default: 0
    },
    tax: {
        type: Number,
        default: 0
    },
    shippingFee: {
        type: Number,
        default: 0
    },
    finalAmount: {
        type: String,
        required: true
    },
    address: {
        name: {
            type: String,
            required: true
        },
        phone: {
            type: String,
            required: true
        },
        altPhone: {
            type: String
        },
        addressType: {
            type: String,
            required: true
        },
        city: {
            type: String,
            required: true
        },
        landmark: {
            type: String,
            required: true
        },
        state: {
            type: String,
            required: true
        }
    },
    paymentMethod: {
        type: String,
        required: true,
        enum: ["COD", "Online", "Wallet"]
    },
    paymentStatus: {
        type: String,
        required: true,
        enum: ["Pending", "Completed", "Failed", "Refunded"],
        default: "Pending"
    },
    invoiceDate: {
        type: Date,
    },
    status: {
        type: String,
        required: true,
        enum: ["Pending", "Processing", "Shipped", "Out for Delivery", "Delivered", "Cancelled", "Failed", "Return Request", "Returned"]
    },
    createdOn: {
        type: Date,
        default: Date.now,
        required: true
    },
    deliveredOn: {
        type: Date,
        default: null
    },
    cancelReason: {
        type: String,
        default: null
    },
    cancelledOn: {
        type: Date,
        default: null
    },
    returnReason: {
        type: String,
        default: null
    },
    returnRequestedOn: {
        type: Date,
        default: null
    },
    returnStatus: {
        type: String,
        enum: ["None", "Requested", "Approved", "Rejected", "Completed"],
        default: "None"
    },
    couponApplied: {
        type: Boolean,
        default: false
    },
    couponDetails: {
        code: String,
        discount: Number
    },
    statusHistory: [{
        status: String,
        updatedOn: {
            type: Date,
            default: Date.now
        },
        updatedBy: {
            type: Schema.Types.ObjectId,
            ref: "User"
        },
        note: String
    }]
});

const Order = mongoose.model("Order", orderSchema);
export default Order;