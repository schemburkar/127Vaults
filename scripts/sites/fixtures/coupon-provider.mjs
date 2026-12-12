// In-memory Dodo checkout and fully discounted settlement for the local journey.
import assert from 'node:assert/strict';

export function couponProvider(email) {
  const productId = 'pdt_journey', subscriptionId = 'sub_journey', businessId = 'biz_journey';
  const sessionId = 'cks_journey', paymentId = 'pay_journey', invoiceId = 'inv_journey';
  const previous = new Date(Date.now() - 60000).toISOString(), next = new Date(Date.now() + 86400000).toISOString();
  const customer = { customer_id: 'cus_journey', email };
  let metadata;
  const used = [];
  const bindings = {
    DODO_ENABLED: '1', DODO_MODE: 'live_mode', DODO_API_KEY: 'fixture-only', DODO_WEBHOOK_SECRET: 'fixture-only', DODO_BUSINESS_ID: businessId,
    DODO_PLANS: JSON.stringify({ 'personal-annual': { productId, plan: 'personal', majorVersion: 0, maxUsers: 5, prices: { USD: 2000 } } }),
  };

  async function fetch(request) {
    const url = new URL(request.url);
    assert.equal(url.origin, 'https://live.dodopayments.com');
    used.push(url.pathname);
    switch (url.pathname) {
      case '/checkouts': {
        assert.equal(request.method, 'POST');
        const order = await request.json();
        assert.deepEqual(order.discount_codes, ['JOURNEY']);
        assert.equal(order.customer.email, email);
        metadata = order.metadata;
        return Response.json({ checkout_url: 'https://checkout.dodopayments.com/buy/journey-fixture', session_id: sessionId });
      }
      case '/checkouts/' + sessionId: return Response.json({ subscription_id: subscriptionId, payment_id: paymentId });
      case '/subscriptions/' + subscriptionId: return Response.json({
        subscription_id: subscriptionId, status: 'active', product_id: productId, quantity: 1, trial_period_days: 0,
        currency: 'USD', customer, metadata, previous_billing_date: previous, next_billing_date: next,
      });
      case '/payments/' + paymentId: return Response.json({
        payment_id: paymentId, business_id: businessId, subscription_id: subscriptionId, metadata, customer,
        status: 'succeeded', total_amount: 0, currency: 'USD', created_at: previous, checkout_session_id: sessionId,
        charge_type: 'new', service_periods: [{ subscription_id: subscriptionId, starts_at: previous, ends_at: next }],
        invoice_id: invoiceId, refunds: [], disputes: [],
        discounts: [{ discount_id: 'dsc_journey', business_id: businessId, type: 'percentage', amount: 10000, restricted_to: [productId] }],
      });
      case '/billing/invoices/' + invoiceId: return Response.json({
        invoice_id: invoiceId, business_id: businessId, customer, currency: 'USD', subscription_ids: [subscriptionId],
        status: 'paid', total_amount: 0, amount_due: 0, amount_paid: 0, credits: 0, tax: 0, amount_refunded: 0,
        tags: [], discount_ids: ['dsc_journey'],
        lines: [{ kind: 'subscription', product_id: productId, subscription_id: subscriptionId, quantity: 1, unit_amount: 2000,
          period_start: previous, period_end: next }],
      });
      default: throw Error('Unexpected request to the coupon fixture.');
    }
  }
  return { bindings, fetch, used };
}
