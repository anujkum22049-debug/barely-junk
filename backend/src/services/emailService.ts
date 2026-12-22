import crypto from 'node:crypto';
import nodemailer from 'nodemailer';
import { getCols, isDatabaseConfigured } from '../db/mongodb.ts';
import type { Order } from '../../../shared/types.ts';
import {
  escapeEmailHtml,
  isSmtpConfigured,
  resolveSmtpFromAddress,
  sanitizeHeaderText,
} from './config.ts';

export interface EmailMessageContent {
  subject: string;
  text: string;
  html: string;
}

export interface EmailClaimStore {
  claim(eventKey: string, eventName: string): Promise<boolean>;
  release(eventKey: string): Promise<void>;
}

export interface EmailSendTransport {
  sendMail(params: {
    from: string;
    to: string;
    subject: string;
    text: string;
    html: string;
  }): Promise<void>;
}

function createMongoEmailClaimStore(): EmailClaimStore {
  return {
    async claim(eventKey, eventName) {
      if (!isDatabaseConfigured()) return true;
      const cols = await getCols();
      const result = await cols.webhookEvents.updateOne(
        { eventId: eventKey },
        {
          $setOnInsert: {
            id: `em_${crypto.randomUUID()}`,
            eventId: eventKey,
            eventName,
            cashfreeOrderId: null,
            cashfreePaymentId: null,
            eventCreatedAt: Math.floor(Date.now() / 1000),
            processedAt: new Date().toISOString(),
          },
        },
        { upsert: true }
      );
      return (result.upsertedCount ?? 0) > 0;
    },
    async release(eventKey) {
      if (!isDatabaseConfigured()) return;
      const cols = await getCols();
      await cols.webhookEvents.deleteOne({ eventId: eventKey });
    },
  };
}

function createNodemailerTransport(): EmailSendTransport {
  const port = Number(process.env.SMTP_PORT || '587');
  const secure = process.env.SMTP_SECURE === 'true' || port === 465;

  const transporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST!.trim(),
    port,
    secure,
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 15_000,
    dnsTimeout: 5_000,
    auth: {
      user: process.env.SMTP_USER!.trim(),
      pass: process.env.SMTP_PASS!.trim(),
    },
  });

  return {
    async sendMail(params) {
      await transporter.sendMail(params);
    },
  };
}

function wrapBrandedEmailHtml(params: {
  storeName: string;
  heading: string;
  preheader: string;
  bodyHtml: string;
  supportEmail: string;
}): string {
  const safeStoreName = escapeEmailHtml(params.storeName);
  const safeHeading = escapeEmailHtml(params.heading);
  const safeSupportEmail = escapeEmailHtml(params.supportEmail);

  return `
    <div style="font-family: 'Plus Jakarta Sans', Arial, sans-serif; background:#FBF9F4; padding:24px; color:#1D3F1E;">
      <span style="display:none; max-height:0; overflow:hidden; opacity:0;">${escapeEmailHtml(params.preheader)}</span>
      <div style="max-width:560px; margin:0 auto; background:#FFFFFF; border:1px solid #EAE5D9; border-radius:16px; padding:28px;">
        <p style="margin:0 0 6px; font-size:12px; font-weight:700; letter-spacing:0.08em; text-transform:uppercase; color:#3a6b35;">${safeStoreName}</p>
        <h2 style="margin:0 0 16px; color:#1D3F1E; font-size:20px;">${safeHeading}</h2>
        ${params.bodyHtml}
        <hr style="border:none; border-top:1px solid #EAE5D9; margin:24px 0 16px;" />
        <p style="margin:0; color:#6B7280; font-size:12px; line-height:1.5;">
          Questions about your order? Reply or contact us at
          <a href="mailto:${safeSupportEmail}" style="color:#1D3F1E; font-weight:600;">${safeSupportEmail}</a>.
        </p>
      </div>
    </div>
  `;
}

function renderOrderItemsTable(order: Order): string {
  const rows = order.items
    .map(
      (item) => `
      <tr>
        <td style="padding:8px 0; border-bottom:1px solid #F3EFE6; font-size:13px; color:#1F2937;">
          ${escapeEmailHtml(item.name)} <span style="color:#6B7280;">(${escapeEmailHtml(item.packSize)})</span> × ${item.quantity}
        </td>
        <td style="padding:8px 0; border-bottom:1px solid #F3EFE6; font-size:13px; color:#1D3F1E; font-weight:600; text-align:right;">
          ₹${(item.unitPrice * item.quantity).toFixed(2).replace(/\.00$/, '')}
        </td>
      </tr>`
    )
    .join('');

  return `
    <table style="width:100%; border-collapse:collapse; margin:14px 0;">
      <tbody>
        ${rows}
        <tr>
          <td style="padding:10px 0 4px; font-size:14px; font-weight:700; color:#1D3F1E;">Total Paid</td>
          <td style="padding:10px 0 4px; font-size:14px; font-weight:800; color:#1D3F1E; text-align:right;">₹${order.total.toFixed(2).replace(/\.00$/, '')}</td>
        </tr>
      </tbody>
    </table>
  `;
}

export function buildOrderConfirmedEmail(params: {
  order: Order;
  storeName: string;
  supportEmail: string;
}): EmailMessageContent {
  const { order, storeName, supportEmail } = params;
  const customerName = sanitizeHeaderText(
    order.customerName || order.address.fullName || 'Valued Customer'
  );
  const safeOrderId = sanitizeHeaderText(order.id);
  const itemsText = order.items
    .map((item) => `- ${item.name} (${item.packSize}) x ${item.quantity}: ₹${item.unitPrice * item.quantity}`)
    .join('\n');

  const bodyHtml = `
    <p style="margin:0 0 12px; color:#374151; font-size:14px;">Hi ${escapeEmailHtml(customerName)},</p>
    <p style="margin:0 0 14px; color:#374151; font-size:14px; line-height:1.5;">
      Thank you for your order! Your payment has been verified and order
      <strong>#${escapeEmailHtml(safeOrderId)}</strong> is confirmed.
    </p>
    ${renderOrderItemsTable(order)}
    <div style="background:#FBF9F4; border:1px solid #EAE5D9; border-radius:12px; padding:12px 14px; font-size:12px; color:#374151; line-height:1.5;">
      <strong>Delivery Address:</strong><br/>
      ${escapeEmailHtml(order.address.fullName)} · ${escapeEmailHtml(order.address.phone)}<br/>
      ${escapeEmailHtml(order.address.houseBuilding)}, ${escapeEmailHtml(order.address.streetArea)},
      ${escapeEmailHtml(order.address.city)}, ${escapeEmailHtml(order.address.state)} — ${escapeEmailHtml(order.address.pincode)}
    </div>
  `;

  return {
    subject: `Order Confirmed #${safeOrderId} — ${sanitizeHeaderText(storeName)}`,
    text: `Hi ${customerName},\n\nYour payment is verified and order #${safeOrderId} is confirmed.\n\nItems:\n${itemsText}\n\nTotal Paid: ₹${order.total}\nDelivering to: ${order.address.city}, ${order.address.state} - ${order.address.pincode}\n\nSupport: ${supportEmail}`,
    html: wrapBrandedEmailHtml({
      storeName,
      heading: `Order Confirmed (#${safeOrderId})`,
      preheader: `Your payment for order #${safeOrderId} is confirmed.`,
      bodyHtml,
      supportEmail,
    }),
  };
}

export function buildOrderDispatchedEmail(params: {
  order: Order;
  storeName: string;
  supportEmail: string;
}): EmailMessageContent {
  const { order, storeName, supportEmail } = params;
  const customerName = sanitizeHeaderText(
    order.customerName || order.address.fullName || 'Valued Customer'
  );
  const safeOrderId = sanitizeHeaderText(order.id);
  const courier = order.trackingCourier?.trim();
  const trackingNumber = order.trackingNumber?.trim();
  const trackingUrl = order.trackingUrl?.trim();

  const safeTrackingUrl =
    trackingUrl && (trackingUrl.startsWith('https://') || trackingUrl.startsWith('http://'))
      ? trackingUrl
      : '';

  const trackingBlockHtml =
    courier || trackingNumber || safeTrackingUrl
      ? `<div style="background:#F6F3EA; border:1px solid #EAE5D9; border-radius:12px; padding:12px 14px; font-size:13px; color:#1D3F1E; margin:14px 0;">
          ${courier ? `<div><strong>Courier:</strong> ${escapeEmailHtml(courier)}</div>` : ''}
          ${trackingNumber ? `<div><strong>Tracking Number:</strong> ${escapeEmailHtml(trackingNumber)}</div>` : ''}
          ${safeTrackingUrl ? `<div style="margin-top:6px;"><a href="${escapeEmailHtml(safeTrackingUrl)}" style="color:#3a6b35; font-weight:700;">Track Shipment</a></div>` : ''}
        </div>`
      : '';

  const bodyHtml = `
    <p style="margin:0 0 12px; color:#374151; font-size:14px;">Hi ${escapeEmailHtml(customerName)},</p>
    <p style="margin:0 0 14px; color:#374151; font-size:14px; line-height:1.5;">
      Good news! Your Barely Junk order <strong>#${escapeEmailHtml(safeOrderId)}</strong> has been dispatched and is on its way.
    </p>
    ${trackingBlockHtml}
    ${renderOrderItemsTable(order)}
  `;

  const trackingText = [
    courier ? `Courier: ${courier}` : '',
    trackingNumber ? `Tracking Number: ${trackingNumber}` : '',
    safeTrackingUrl ? `Track Shipment: ${safeTrackingUrl}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  return {
    subject: `Order Dispatched #${safeOrderId} — ${sanitizeHeaderText(storeName)}`,
    text: `Hi ${customerName},\n\nYour order #${safeOrderId} has been dispatched.${trackingText ? `\n\n${trackingText}` : ''}\n\nSupport: ${supportEmail}`,
    html: wrapBrandedEmailHtml({
      storeName,
      heading: `Order Dispatched (#${safeOrderId})`,
      preheader: `Your order #${safeOrderId} has been shipped.`,
      bodyHtml,
      supportEmail,
    }),
  };
}

export function buildOrderCancelledEmail(params: {
  order: Order;
  reason?: string;
  refundId?: string;
  refundAmountRupees?: number;
  storeName: string;
  supportEmail: string;
}): EmailMessageContent {
  const { order, reason, refundId, refundAmountRupees, storeName, supportEmail } = params;
  const customerName = sanitizeHeaderText(
    order.customerName || order.address.fullName || 'Valued Customer'
  );
  const safeOrderId = sanitizeHeaderText(order.id);
  const cleanReason = reason?.trim() || order.cancellationReason?.trim() || 'Cancelled as requested.';

  const refundHtml =
    refundId && refundAmountRupees && refundAmountRupees > 0
      ? `<div style="background:#F6F3EA; border:1px solid #EAE5D9; border-radius:12px; padding:12px 14px; font-size:13px; color:#1D3F1E; margin:14px 0;">
          <strong>Refund Initiated:</strong> ₹${refundAmountRupees.toFixed(2).replace(/\.00$/, '')}<br/>
          <strong>Reference:</strong> ${escapeEmailHtml(refundId)}<br/>
          <span style="font-size:12px; color:#4B5563;">Refunds typically reflect in your original payment method within 5–7 business days.</span>
        </div>`
      : '';

  const bodyHtml = `
    <p style="margin:0 0 12px; color:#374151; font-size:14px;">Hi ${escapeEmailHtml(customerName)},</p>
    <p style="margin:0 0 14px; color:#374151; font-size:14px; line-height:1.5;">
      Your order <strong>#${escapeEmailHtml(safeOrderId)}</strong> has been cancelled.
    </p>
    <p style="margin:0 0 14px; color:#4B5563; font-size:13px;">
      <strong>Reason:</strong> ${escapeEmailHtml(cleanReason)}
    </p>
    ${refundHtml}
  `;

  return {
    subject: `Order Cancelled #${safeOrderId} — ${sanitizeHeaderText(storeName)}`,
    text: `Hi ${customerName},\n\nYour order #${safeOrderId} has been cancelled.\nReason: ${cleanReason}${refundId && refundAmountRupees ? `\nRefund of ₹${refundAmountRupees} initiated (Ref: ${refundId}).` : ''}\n\nSupport: ${supportEmail}`,
    html: wrapBrandedEmailHtml({
      storeName,
      heading: `Order Cancelled (#${safeOrderId})`,
      preheader: `Update regarding your order #${safeOrderId}.`,
      bodyHtml,
      supportEmail,
    }),
  };
}

export function buildRefundUpdateEmail(params: {
  order: Order;
  refundId: string;
  amountRupees: number;
  refundStatus: string;
  reason?: string;
  storeName: string;
  supportEmail: string;
}): EmailMessageContent {
  const { order, refundId, amountRupees, refundStatus, reason, storeName, supportEmail } = params;
  const customerName = sanitizeHeaderText(
    order.customerName || order.address.fullName || 'Valued Customer'
  );
  const safeOrderId = sanitizeHeaderText(order.id);
  const statusLabel =
    refundStatus === 'Processed'
      ? 'Processed'
      : refundStatus === 'Partially Processed'
        ? 'Partially Processed'
        : refundStatus === 'Failed'
          ? 'Failed'
          : 'Initiated';

  const bodyHtml = `
    <p style="margin:0 0 12px; color:#374151; font-size:14px;">Hi ${escapeEmailHtml(customerName)},</p>
    <p style="margin:0 0 14px; color:#374151; font-size:14px; line-height:1.5;">
      ${
        statusLabel === 'Failed'
          ? `A refund attempt for your order <strong>#${escapeEmailHtml(safeOrderId)}</strong> could not be completed by the payment bank.`
          : `A refund for your order <strong>#${escapeEmailHtml(safeOrderId)}</strong> has been <strong>${escapeEmailHtml(statusLabel.toLowerCase())}</strong>.`
      }
    </p>
    <div style="background:#F6F3EA; border:1px solid #EAE5D9; border-radius:12px; padding:14px; font-size:13px; color:#1D3F1E;">
      <div><strong>Refund Amount:</strong> ₹${amountRupees.toFixed(2).replace(/\.00$/, '')}</div>
      <div><strong>Refund Reference:</strong> ${escapeEmailHtml(refundId)}</div>
      <div><strong>Status:</strong> ${escapeEmailHtml(refundStatus)}</div>
      ${reason ? `<div><strong>Note:</strong> ${escapeEmailHtml(reason)}</div>` : ''}
    </div>
    <p style="margin:14px 0 0; color:#4B5563; font-size:12px; line-height:1.5;">
      ${
        statusLabel === 'Failed'
          ? `Your refundable balance remains intact. Our team can re-initiate the refund shortly, or reply to ${escapeEmailHtml(supportEmail)} for help.`
          : 'Depending on your bank or UPI provider, refunds usually settle within 5–7 business days.'
      }
    </p>
  `;

  return {
    subject: `Refund ${statusLabel} for Order #${safeOrderId} — ${sanitizeHeaderText(storeName)}`,
    text: `Hi ${customerName},\n\nA refund of ₹${amountRupees} for order #${safeOrderId} has been ${statusLabel.toLowerCase()} (Ref: ${refundId}).\n\nSupport: ${supportEmail}`,
    html: wrapBrandedEmailHtml({
      storeName,
      heading: `Refund ${statusLabel} (#${safeOrderId})`,
      preheader: `Refund update of ₹${amountRupees} for order #${safeOrderId}.`,
      bodyHtml,
      supportEmail,
    }),
  };
}

export async function dispatchIdempotentTransactionalEmail(params: {
  dedupKey: string;
  eventName: string;
  to: string | undefined;
  content: EmailMessageContent;
  claimStore?: EmailClaimStore;
  transport?: EmailSendTransport;
  smtpConfigured?: boolean;
}): Promise<{ status: 'sent' | 'duplicate' | 'skipped-no-smtp' | 'skipped-no-recipient' | 'failed' }> {
  const recipient = params.to?.trim();
  if (!recipient || !recipient.includes('@')) {
    return { status: 'skipped-no-recipient' };
  }

  const smtpReady = params.smtpConfigured ?? isSmtpConfigured();
  if (!smtpReady) {
    return { status: 'skipped-no-smtp' };
  }

  const claimStore = params.claimStore ?? createMongoEmailClaimStore();
  let claimed = false;
  try {
    claimed = await claimStore.claim(params.dedupKey, params.eventName);
    if (!claimed) {
      return { status: 'duplicate' };
    }

    const transport = params.transport ?? createNodemailerTransport();
    await transport.sendMail({
      from: resolveSmtpFromAddress(),
      to: recipient,
      subject: params.content.subject,
      text: params.content.text,
      html: params.content.html,
    });
    return { status: 'sent' };
  } catch (err) {
    if (claimed) {
      await claimStore.release(params.dedupKey).catch(() => {});
    }
    console.warn(`[email] Non-blocking transactional email failure (${params.eventName}):`, err);
    return { status: 'failed' };
  }
}
