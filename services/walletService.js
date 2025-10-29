const crypto = require('crypto');
const razorpay = require('../config/razorpay');
const Wallet = require('../models/walletSchema');
const Transaction = require('../models/transactionSchema');

/**
 * Wallet Service
 *
 * Responsibilities:
 *  - Ensure wallet exists for a user
 *  - Credit/Debit wallet with validation and error handling
 *  - Record immutable Transaction ledger entries for each movement
 *  - Maintain legacy wallet.transactions array for backward compatibility
 *  - Razorpay wallet top-up initiation and verification
 */

/**
 * Ensure a wallet document exists for the user
 */
async function ensureWallet(userId) {
  let wallet = await Wallet.findOne({ userId });
  if (!wallet) {
    wallet = new Wallet({ userId, balance: 0, transactions: [] });
    await wallet.save();
  }
  return wallet;
}

/**
 * Get wallet with balance
 */
async function getWallet(userId) {
  return ensureWallet(userId);
}

/**
 * Internal helper to append to legacy wallet.transactions array and create a Transaction ledger document.
 * This maintains backward compatibility and provides normalized reporting.
 */
async function recordTransaction({ userId, wallet, amount, type, source, referenceModel = 'None', referenceId = null, notes = '', status = 'SUCCESS', currency = 'INR', metadata = {} }) {
  // Append subdocument to wallet.transactions for compatibility
  const isCredit = type === 'CREDIT' || type === 'REFUND' || type === 'TOPUP';
  const legacyType = isCredit ? 'Credit' : 'Debit';

  wallet.transactions.push({
    type: legacyType,
    amount,
    description: notes || `${legacyType} via ${source}`,
    orderId: referenceId || null,
    status: status === 'SUCCESS' ? 'Completed' : (status === 'PENDING' ? 'Pending' : 'Failed')
  });

  // Snapshot after applying amount already performed by caller
  const tx = new Transaction({
    user: userId,
    wallet: wallet._id,
    amount,
    currency,
    type,
    source,
    referenceModel,
    referenceId,
    notes,
    balanceAfter: wallet.balance,
    status,
    metadata,
  });
  await tx.save();
  return tx;
}

/**
 * Credit wallet
 */
async function credit(userId, amount, { source = 'ADJUSTMENT', referenceModel = 'None', referenceId = null, notes = '', metadata = {} } = {}) {
  if (!userId) throw new Error('userId is required');
  const value = Number(amount);
  if (!Number.isFinite(value) || value <= 0) throw new Error('Invalid amount');

  const wallet = await ensureWallet(userId);

  // Update balance first
  wallet.balance += value;

  // Record both legacy and normalized transactions
  const tx = await recordTransaction({
    userId,
    wallet,
    amount: value,
    type: source === 'ORDER_CANCEL_REFUND' || source === 'ORDER_RETURN_REFUND' ? 'REFUND' : 'CREDIT',
    source,
    referenceModel,
    referenceId,
    notes,
    status: 'SUCCESS',
    metadata,
  });

  await wallet.save();
  return { wallet, tx };
}

/**
 * Debit wallet
 */
async function debit(userId, amount, { source = 'ORDER_PAYMENT', referenceModel = 'None', referenceId = null, notes = '', metadata = {} } = {}) {
  if (!userId) throw new Error('userId is required');
  const value = Number(amount);
  if (!Number.isFinite(value) || value <= 0) throw new Error('Invalid amount');

  const wallet = await ensureWallet(userId);
  if (wallet.balance < value) throw new Error('Insufficient wallet balance');

  // Update balance first
  wallet.balance -= value;

  // Record both legacy and normalized transactions
  const tx = await recordTransaction({
    userId,
    wallet,
    amount: value,
    type: 'DEBIT',
    source,
    referenceModel,
    referenceId,
    notes,
    status: 'SUCCESS',
    metadata,
  });

  await wallet.save();
  return { wallet, tx };
}

/**
 * List transactions with optional filters and pagination
 */
async function getTransactions(userId, { type, source, from, to, page = 1, limit = 10 } = {}) {
  const query = { user: userId };
  if (type) query.type = type; // CREDIT | DEBIT | REFUND | TOPUP
  if (source) query.source = source;

  if (from || to) {
    query.createdAt = {};
    if (from) query.createdAt.$gte = new Date(from);
    if (to) query.createdAt.$lte = new Date(to);
  }

  const skip = (Math.max(1, parseInt(page)) - 1) * Math.max(1, parseInt(limit));
  const [items, total] = await Promise.all([
    Transaction.find(query).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    Transaction.countDocuments(query),
  ]);

  return { items, total, page: parseInt(page), pages: Math.ceil(total / limit) };
}

/**
 * Create Razorpay order for wallet top-up
 * amount in INR (not paise). Will be converted to paise for Razorpay.
 */
async function createTopupOrder(userId, amount) {
  const value = Number(amount);
  if (!Number.isFinite(value) || value < 1) throw new Error('Top-up amount must be at least ₹1');

  const rpOrder = await razorpay.orders.create({
    amount: Math.round(value * 100),
    currency: 'INR',
    receipt: `WALLET-${userId}-${Date.now()}`,
    notes: { user_id: String(userId), purpose: 'WALLET_TOPUP' },
  });

  return rpOrder; // id, amount, currency, receipt
}

/**
 * Verify Razorpay top-up signature and credit wallet if valid
 */
async function verifyTopupPayment({ userId, razorpay_order_id, razorpay_payment_id, razorpay_signature }) {
  if (!userId) throw new Error('Unauthorized');
  if (!razorpay_order_id || !razorpay_payment_id || !razorpay_signature) {
    throw new Error('Missing payment verification fields');
  }

  const text = `${razorpay_order_id}|${razorpay_payment_id}`;
  const expected = crypto
    .createHmac('sha256', process.env.RAZORPAY_KEY_SECRET)
    .update(text)
    .digest('hex');

  if (expected !== razorpay_signature) {
    throw new Error('Invalid payment signature');
  }

  // Amount must be fetched via Razorpay API if needed; here we infer from order id is not possible without API call.
  // Alternative: Client can send the displayed amount back; to prevent tampering, you can store a server-side map of rp order -> amount when creating order.
  // For now, we recommend the controller maintain a cache (e.g., in DB or session). To keep this service stateless, accept amount from controller if needed.
  return { ok: true };
}

/**
 * Helper to finalize a top-up after verification by crediting the wallet with the known amount
 */
async function finalizeTopup(userId, amount, { razorpayOrderId, razorpayPaymentId }) {
  const { wallet, tx } = await credit(userId, Number(amount), {
    source: 'WALLET_TOPUP_RAZORPAY',
    referenceModel: 'RazorpayOrder',
    referenceId: razorpayOrderId,
    notes: 'Wallet top-up via Razorpay',
    metadata: { razorpayPaymentId },
  });
  return { wallet, tx };
}

module.exports = {
  ensureWallet,
  getWallet,
  credit,
  debit,
  getTransactions,
  createTopupOrder,
  verifyTopupPayment,
  finalizeTopup,
};
