const walletService = require('../../services/walletService');

// Render wallet page with balance and recent transactions
async function getWalletPage(req, res) {
  try {
    const user = req.session.user || req.user;
    const userId = user?._id;
    if (!userId) return res.redirect('/login');

    const wallet = await walletService.getWallet(userId);
    const { items: transactions } = await walletService.getTransactions(userId, { page: 1, limit: 10 });

    return res.render('wallet', {
      user,
      wallet,
      transactions,
      title: 'My Wallet',
    });
  } catch (err) {
    console.error('Error loading wallet page:', err);
    return res.status(500).render('pageNotFound');
  }
}

// Render full wallet transaction history with filters
async function getWalletHistory(req, res) {
  try {
    const user = req.session.user || req.user;
    const userId = user?._id;
    if (!userId) return res.redirect('/login');

    const { type, source, from, to } = req.query;
    const page = parseInt(req.query.page) || 1;
    const limit = 10;

    const wallet = await walletService.getWallet(userId);
    const result = await walletService.getTransactions(userId, { type, source, from, to, page, limit });

    return res.render('walletHistory', {
      user,
      wallet,
      type: type || '',
      source: source || '',
      from: from || '',
      to: to || '',
      transactions: result.items,
      currentPage: result.page,
      totalPages: result.pages,
      total: result.total,
      title: 'Wallet History',
    });
  } catch (err) {
    console.error('Error loading wallet history:', err);
    return res.status(500).render('pageNotFound');
  }
}

// Initiate Razorpay top-up order
async function postTopupInit(req, res) {
  try {
    const userId = (req.session.user?._id || req.user?._id);
    if (!userId) return res.status(401).json({ success: false, message: 'Unauthorized' });

    const { amount } = req.body;
    const value = Number(amount);
    if (!Number.isFinite(value) || value < 1) {
      return res.status(400).json({ success: false, message: 'Enter a valid amount (minimum ₹1)' });
    }

    const rpOrder = await walletService.createTopupOrder(userId, value);

    // Persist mapping in session to protect amount tampering
    req.session.walletTopup = { orderId: rpOrder.id, amount: value };

    return res.json({
      success: true,
      keyId: process.env.RAZORPAY_KEY_ID,
      razorpayOrderId: rpOrder.id,
      amount: rpOrder.amount, // paise
      currency: rpOrder.currency,
      receipt: rpOrder.receipt,
    });
  } catch (err) {
    console.error('Error initiating wallet top-up:', err);
    return res.status(500).json({ success: false, message: 'Failed to initiate top-up' });
  }
}

// Verify Razorpay top-up and credit wallet
async function postTopupVerify(req, res) {
  try {
    const userId = (req.session.user?._id || req.user?._id);
    if (!userId) return res.status(401).json({ success: false, message: 'Unauthorized' });

    const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = req.body;

    const validation = await walletService.verifyTopupPayment({ userId, razorpay_order_id, razorpay_payment_id, razorpay_signature });
    if (!validation.ok) {
      return res.status(400).json({ success: false, message: 'Invalid payment' });
    }

    // Retrieve expected amount from session
    const sessionTopup = req.session.walletTopup;
    if (!sessionTopup || sessionTopup.orderId !== razorpay_order_id) {
      return res.status(400).json({ success: false, message: 'Session expired or invalid order' });
    }

    const amountInINR = Number(sessionTopup.amount);
    const { wallet } = await walletService.finalizeTopup(userId, amountInINR, {
      razorpayOrderId: razorpay_order_id,
      razorpayPaymentId: razorpay_payment_id,
    });

    // Clear session to prevent replay
    delete req.session.walletTopup;

    return res.json({ success: true, balance: wallet.balance });
  } catch (err) {
    console.error('Error verifying wallet top-up:', err);
    return res.status(500).json({ success: false, message: 'Top-up verification failed' });
  }
}

module.exports = {
  getWalletPage,
  getWalletHistory,
  postTopupInit,
  postTopupVerify,
};
