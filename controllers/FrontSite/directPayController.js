const {
  validateDirectPayRequest,
  toPaisas,
  generateTransactionId,
  generateChecksum,
  buildPayinUrl
} = require("../../helper/directPayUtil");

exports.createDirectPayPayment = async (req, res) => {
  try {
 

    const {
      planId,
      amount,
      payerName,
      email,
      msisdn,
      successRedirectUrl,
      failedRedirectUrl
    } = req.body;
    // Oct 2026 security pass: the logged-in user (route has validateToken),
    // never a userId from the body.
    const userId = req.user && req.user.id;
    if (!userId) {
      return res.json({ status: "0", message: "User not loggedIn!" });
    }

    // 1. The amount must be a real RUPEE price of this plan right now: one of
    //    its prices, or her live end-of-trial offer price. DirectPay charges
    //    rupees, so a price in another currency (AED 150) must never go
    //    through as Rs 150 (helper/rupees.js).
    const { pricesOf, trialOfferPrices, RUPEES_ONLY } = require("../../helper/rupees");
    const list = [...(await pricesOf(planId)), ...(await trialOfferPrices(userId, planId))]
      .filter((p) => p.amount === Number(amount));
    const hit = list.find((p) => p.rupees);
    if (!hit) {
      return res.json({ status: "0", message: list.length ? RUPEES_ONLY : "Price changed, please refresh plans" });
    }
    const match = { priceAmount: hit.amount, durationId: hit.durationId };

    // 2. Amount → paisas
    const amountPaisas = toPaisas(amount);

    // 3. IDs & description
    const clientTransactionId = generateTransactionId(planId, userId);
    // Payment attempts (analytics add-on): she opened DirectPay.
    // payment_success later needs this row (one use, within 3 hours).
    await require("../../helper/purchaseLedger").directPayStarted({
      userId,
      planId,
      amount: Number(match.priceAmount),
      durationId: match.durationId,
      ref: clientTransactionId,
    });
    const description = `Fit Her Plan ${planId}`;

    // 4. Checksum
    const checksum = generateChecksum(
      clientTransactionId,
      description,
      amountPaisas
    );

    // 5. Build final URL
    const paymentUrl = buildPayinUrl({
      clientTransactionId,
      amountPaisas,
      description,
      payerName,
      email,
      msisdn,
      checksum,
      successRedirectUrl,
      failedRedirectUrl
    });

    // 6. Respond
    return res.json({
      status: "1",
      message: "OK",
      data: {
        url: paymentUrl,
        client_transaction_id: clientTransactionId
      }
    });

  } catch (error) {
    console.error("DirectPay Controller Error:", error);
    return res.json({
      status: "0",
      message: "Internal server error"
    });
  }
};
