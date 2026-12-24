import crypto from 'node:crypto';
import nodemailer from 'nodemailer';
import {
  DEFAULT_PUBLIC_LOGO_PATH,
  resolvePublicProductOgImage,
} from '../../../shared/seoCatalog.ts';
import type { Order } from '../../../shared/types.ts';
import { getCols, isDatabaseConfigured } from '../db/mongodb.ts';
import {
  escapeEmailHtml,
  isSmtpConfigured,
  resolveSmtpFromAddress,
  resolveSmtpReplyToAddress,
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
    replyTo?: string;
    subject: string;
    text: string;
    html: string;
  }): Promise<void>;
}

export interface EmailBrandContext {
  storeName: string;
  supportEmail: string;
  supportPhone?: string;
  supportHours?: string;
  baseUrl?: string;
}

const DEFAULT_PUBLIC_BASE_URL = 'https://barelyjunk.tech';

export function resolveEmailPublicBaseUrl(overrideBaseUrl?: string): string {
  const candidates = [overrideBaseUrl, process.env.APP_URL, DEFAULT_PUBLIC_BASE_URL];
  for (const candidate of candidates) {
    const trimmed = (candidate ?? '').trim().replace(/\/+$/, '');
    if (!trimmed) continue;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        return parsed.origin;
      }
    } catch {
      // Ignore malformed candidate and fall through to next safe value
    }
  }
  return DEFAULT_PUBLIC_BASE_URL;
}

export function sanitizeEmailHttpUrl(rawUrl: string | undefined | null): string {
  const trimmed = (rawUrl ?? '').trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
  } catch {
    // Reject relative, malformed, or unsafe URL schemes
  }
  return '';
}

export function resolveEmailAssetUrl(
  imageOrKey: string | undefined,
  baseUrl?: string,
  productId?: string
): string {
  const origin = resolveEmailPublicBaseUrl(baseUrl);
  const resolvedPath = resolvePublicProductOgImage(imageOrKey, productId);
  if (resolvedPath.startsWith('https://') || resolvedPath.startsWith('http://')) {
    return sanitizeEmailHttpUrl(resolvedPath);
  }
  const normalizedPath = resolvedPath.startsWith('/') ? resolvedPath : `/${resolvedPath}`;
  return `${origin}${normalizedPath}`;
}

export function resolveEmailLogoUrl(baseUrl?: string): string {
  const origin = resolveEmailPublicBaseUrl(baseUrl);
  return `${origin}${DEFAULT_PUBLIC_LOGO_PATH}`;
}

function formatInrAmount(amount: number): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  return `₹${safe.toFixed(2).replace(/\.00$/, '')}`;
}

function formatEmailDateTime(isoOrDisplay?: string | null, fallback?: string): string {
  const raw = (isoOrDisplay ?? '').trim();
  if (raw) {
    const parsed = new Date(raw);
    if (Number.isFinite(parsed.getTime()) && raw.includes('T')) {
      try {
        return new Intl.DateTimeFormat('en-IN', {
          day: '2-digit',
          month: 'short',
          year: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
          hour12: true,
          timeZone: 'Asia/Kolkata',
        }).format(parsed) + ' IST';
      } catch {
        return raw;
      }
    }
    return raw;
  }
  return (fallback ?? '').trim();
}

function formatEmailDateOnly(isoOrDisplay?: string | null): string {
  const raw = (isoOrDisplay ?? '').trim();
  if (!raw) return '';
  const parsed = new Date(raw);
  if (Number.isFinite(parsed.getTime()) && raw.includes('T')) {
    try {
      return new Intl.DateTimeFormat('en-IN', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
        timeZone: 'Asia/Kolkata',
      }).format(parsed);
    } catch {
      return raw;
    }
  }
  return raw;
}

function getSafeOrderCustomerName(order: Order): string {
  return sanitizeHeaderText(
    order.customerName || order.address?.fullName || 'Valued Customer'
  );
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

export type EmailBadgeTone = 'green' | 'blue' | 'amber' | 'red';

const BADGE_STYLES: Record<EmailBadgeTone, { bg: string; border: string; text: string }> = {
  green: { bg: '#ECFDF3', border: '#BBF7D0', text: '#166534' },
  blue: { bg: '#EFF6FF', border: '#BFDBFE', text: '#1E40AF' },
  amber: { bg: '#FFFBEB', border: '#FDE68A', text: '#92400E' },
  red: { bg: '#FEF2F2', border: '#FECACA', text: '#991B1B' },
};

function renderBadgeHtml(label: string, tone: EmailBadgeTone): string {
  const style = BADGE_STYLES[tone];
  return `<span style="display:inline-block; background-color:${style.bg}; border:1px solid ${style.border}; color:${style.text}; font-size:11px; font-weight:700; letter-spacing:0.04em; text-transform:uppercase; padding:5px 12px; border-radius:999px; margin-bottom:12px;">${escapeEmailHtml(label)}</span>`;
}

function renderPrimaryButtonHtml(label: string, rawUrl: string): string {
  const safeUrl = sanitizeEmailHttpUrl(rawUrl);
  if (!safeUrl) return '';
  return `
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:20px 0 6px;">
      <tr>
        <td align="center" style="border-radius:10px; background-color:#1D3F1E;">
          <a href="${escapeEmailHtml(safeUrl)}" target="_blank" rel="noopener noreferrer" style="display:inline-block; padding:13px 26px; font-size:14px; font-weight:700; color:#FFFFFF; text-decoration:none; border-radius:10px; letter-spacing:0.01em;">
            ${escapeEmailHtml(label)}
          </a>
        </td>
      </tr>
    </table>
  `;
}

function renderKeyValueCardHtml(
  title: string,
  rows: Array<{ label: string; value: string; mono?: boolean; emphasize?: boolean }>,
  tone: 'cream' | 'soft' = 'cream'
): string {
  const visible = rows.filter((r) => r.value.trim().length > 0);
  if (visible.length === 0) return '';
  const bg = tone === 'cream' ? '#FBF9F4' : '#F6F3EA';
  const rowsHtml = visible
    .map(
      (row, idx) => `
      <tr>
        <td style="padding:${idx === 0 ? '0' : '8px'} 0 0; font-size:12px; color:#6B7280; vertical-align:top; width:42%;">${escapeEmailHtml(row.label)}</td>
        <td style="padding:${idx === 0 ? '0' : '8px'} 0 0; font-size:13px; color:${row.emphasize ? '#1D3F1E' : '#1F2937'}; font-weight:${row.emphasize ? '800' : '600'}; text-align:right; vertical-align:top; ${row.mono ? "font-family:'Courier New', monospace;" : ''} word-break:break-word;">${escapeEmailHtml(row.value)}</td>
      </tr>`
    )
    .join('');

  return `
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:${bg}; border:1px solid #EAE5D9; border-radius:12px; margin:16px 0;">
      <tr>
        <td style="padding:14px 16px;">
          <p style="margin:0 0 10px; font-size:11px; font-weight:700; letter-spacing:0.07em; text-transform:uppercase; color:#3A6B35;">${escapeEmailHtml(title)}</p>
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
            ${rowsHtml}
          </table>
        </td>
      </tr>
    </table>
  `;
}

function wrapBrandedEmailHtml(params: {
  storeName: string;
  heading: string;
  preheader: string;
  bodyHtml: string;
  supportEmail: string;
  supportPhone?: string;
  supportHours?: string;
  baseUrl?: string;
  badgeLabel?: string;
  badgeTone?: EmailBadgeTone;
  accentColor?: string;
}): string {
  const safeStoreName = escapeEmailHtml(params.storeName);
  const safeHeading = escapeEmailHtml(params.heading);
  const safeSupportEmail = escapeEmailHtml(params.supportEmail);
  const safeSupportPhone = params.supportPhone ? escapeEmailHtml(params.supportPhone.trim()) : '';
  const safeSupportHours = params.supportHours ? escapeEmailHtml(params.supportHours.trim()) : '';
  const origin = resolveEmailPublicBaseUrl(params.baseUrl);
  const safeOrigin = escapeEmailHtml(origin);
  const safeLogoUrl = escapeEmailHtml(resolveEmailLogoUrl(origin));
  const accentColor = params.accentColor ?? '#1D3F1E';
  const badgeHtml =
    params.badgeLabel && params.badgeTone
      ? renderBadgeHtml(params.badgeLabel, params.badgeTone)
      : '';

  const supportLines = [
    `<a href="mailto:${safeSupportEmail}" style="color:#1D3F1E; font-weight:700; text-decoration:none;">${safeSupportEmail}</a>`,
    safeSupportPhone ? ` · ${safeSupportPhone}` : '',
  ].join('');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${safeHeading}</title>
  <style>
    @media only screen and (max-width: 600px) {
      .bj-shell { padding: 14px 10px !important; }
      .bj-card-pad { padding: 22px 18px !important; }
      .bj-heading { font-size: 20px !important; }
    }
  </style>
</head>
<body style="margin:0; padding:0; background-color:#F5F3EC; font-family:'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', Arial, sans-serif; color:#1D3F1E; -webkit-font-smoothing:antialiased;">
  <span style="display:none; max-height:0; overflow:hidden; opacity:0; color:transparent;">${escapeEmailHtml(params.preheader)}</span>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#F5F3EC;">
    <tr>
      <td align="center" class="bj-shell" style="padding:28px 16px;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:600px; background-color:#FFFFFF; border:1px solid #E5DFD0; border-radius:18px; overflow:hidden;">
          <tr>
            <td style="height:5px; background-color:${escapeEmailHtml(accentColor)}; font-size:0; line-height:0;">&nbsp;</td>
          </tr>
          <tr>
            <td style="padding:20px 28px; background-color:#FBF9F4; border-bottom:1px solid #EAE5D9;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td style="vertical-align:middle;">
                    <a href="${safeOrigin}" target="_blank" rel="noopener noreferrer" style="text-decoration:none; color:#1D3F1E;">
                      <table role="presentation" cellpadding="0" cellspacing="0" border="0">
                        <tr>
                          <td style="vertical-align:middle; padding-right:10px;">
                            <img src="${safeLogoUrl}" alt="${safeStoreName}" width="36" height="36" style="display:block; width:36px; height:36px; border-radius:10px; object-fit:cover; border:1px solid #EAE5D9;" />
                          </td>
                          <td style="vertical-align:middle;">
                            <div style="font-size:16px; font-weight:800; letter-spacing:0.01em; color:#1D3F1E; line-height:1.1;">${safeStoreName}</div>
                            <div style="font-size:10px; font-weight:700; letter-spacing:0.12em; text-transform:uppercase; color:#3A6B35; margin-top:2px;">Better-For-You Snacks</div>
                          </td>
                        </tr>
                      </table>
                    </a>
                  </td>
                  <td align="right" style="vertical-align:middle; font-size:11px; font-weight:600; color:#6B7280;">
                    <a href="${safeOrigin}/orders" target="_blank" rel="noopener noreferrer" style="color:#3A6B35; text-decoration:none;">My Orders</a>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td class="bj-card-pad" style="padding:28px;">
              ${badgeHtml}
              <h1 class="bj-heading" style="margin:0 0 14px; color:#1D3F1E; font-size:22px; line-height:1.25; font-weight:800;">${safeHeading}</h1>
              ${params.bodyHtml}
            </td>
          </tr>
          <tr>
            <td style="padding:20px 28px; background-color:#FBF9F4; border-top:1px solid #EAE5D9; font-size:12px; color:#6B7280; line-height:1.6;">
              <p style="margin:0 0 6px; color:#374151; font-weight:600;">Need help with your order?</p>
              <p style="margin:0 0 6px;">Contact ${supportLines}${safeSupportHours ? `<br/><span style="color:#6B7280;">${safeSupportHours}</span>` : ''}</p>
              <p style="margin:10px 0 0; font-size:11px; color:#9CA3AF;">
                &copy; ${new Date().getFullYear()} ${safeStoreName} &middot;
                <a href="${safeOrigin}" target="_blank" rel="noopener noreferrer" style="color:#6B7280; text-decoration:underline;">${safeOrigin.replace(/^https?:\/\//, '')}</a>
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

function renderOrderItemsTable(
  order: Order,
  options: {
    baseUrl?: string;
    showImages?: boolean;
    discountRupees?: number;
    totalLabel?: string;
  } = {}
): string {
  const showImages = options.showImages !== false;
  const rows = order.items
    .map((item) => {
      const safeName = escapeEmailHtml(item.name);
      const safeSize = escapeEmailHtml(item.packSize);
      const lineTotal = formatInrAmount(item.unitPrice * item.quantity);
      const unitLabel = formatInrAmount(item.unitPrice);
      const thumbUrl = showImages
        ? sanitizeEmailHttpUrl(resolveEmailAssetUrl(item.image, options.baseUrl, item.productId))
        : '';
      const imgCell = showImages && thumbUrl
        ? `<td style="padding:10px 10px 10px 0; border-bottom:1px solid #F0ECE1; width:52px; vertical-align:top;">
            <img src="${escapeEmailHtml(thumbUrl)}" alt="${safeName}" width="46" height="46" style="display:block; width:46px; height:46px; border-radius:8px; object-fit:cover; border:1px solid #EAE5D9;" />
          </td>`
        : '';
      return `
      <tr>
        ${imgCell}
        <td style="padding:10px 8px 10px 0; border-bottom:1px solid #F0ECE1; font-size:13px; color:#1F2937; vertical-align:top;">
          <div style="font-weight:700; color:#1D3F1E;">${safeName}</div>
          <div style="font-size:12px; color:#6B7280; margin-top:2px;">Pack: ${safeSize} &middot; Qty: ${item.quantity} &middot; ${unitLabel} each</div>
        </td>
        <td style="padding:10px 0; border-bottom:1px solid #F0ECE1; font-size:13px; color:#1D3F1E; font-weight:700; text-align:right; vertical-align:top; white-space:nowrap;">
          ${lineTotal}
        </td>
      </tr>`;
    })
    .join('');

  const discount = Math.max(0, options.discountRupees ?? 0);
  const handling = Math.max(0, order.handlingFee ?? 0);
  const delivery = Math.max(0, order.deliveryFee ?? 0);
  const tax = Math.max(0, order.tax ?? 0);
  const colSpan = showImages ? 2 : 1;
  const totalLabel = options.totalLabel ?? 'Final Total';

  const summaryRows = [
    `<tr><td colspan="${colSpan}" style="padding:10px 0 3px; font-size:12px; color:#6B7280;">Subtotal</td><td style="padding:10px 0 3px; font-size:12px; color:#374151; font-weight:600; text-align:right;">${formatInrAmount(order.subtotal)}</td></tr>`,
    `<tr><td colspan="${colSpan}" style="padding:3px 0; font-size:12px; color:#6B7280;">Delivery Charges</td><td style="padding:3px 0; font-size:12px; color:${delivery === 0 ? '#166534' : '#374151'}; font-weight:600; text-align:right;">${delivery === 0 ? 'Free' : formatInrAmount(delivery)}</td></tr>`,
    handling > 0
      ? `<tr><td colspan="${colSpan}" style="padding:3px 0; font-size:12px; color:#6B7280;">Handling Fee</td><td style="padding:3px 0; font-size:12px; color:#374151; font-weight:600; text-align:right;">${formatInrAmount(handling)}</td></tr>`
      : '',
    discount > 0
      ? `<tr><td colspan="${colSpan}" style="padding:3px 0; font-size:12px; color:#166534;">Discount</td><td style="padding:3px 0; font-size:12px; color:#166534; font-weight:700; text-align:right;">−${formatInrAmount(discount)}</td></tr>`
      : '',
    tax > 0 && order.gstMode === 'exclusive'
      ? `<tr><td colspan="${colSpan}" style="padding:3px 0; font-size:12px; color:#6B7280;">GST${order.gstRatePercent ? ` (${order.gstRatePercent}%)` : ''}</td><td style="padding:3px 0; font-size:12px; color:#374151; font-weight:600; text-align:right;">${formatInrAmount(tax)}</td></tr>`
      : '',
    tax > 0 && order.gstMode === 'inclusive'
      ? `<tr><td colspan="${colSpan}" style="padding:3px 0; font-size:11px; color:#6B7280;">Includes GST${order.gstRatePercent ? ` (${order.gstRatePercent}%)` : ''}</td><td style="padding:3px 0; font-size:11px; color:#6B7280; text-align:right;">${formatInrAmount(tax)}</td></tr>`
      : '',
    `<tr><td colspan="${colSpan}" style="padding:10px 0 0; border-top:1px solid #E5DFD0; font-size:14px; font-weight:800; color:#1D3F1E;">${escapeEmailHtml(totalLabel)}</td><td style="padding:10px 0 0; border-top:1px solid #E5DFD0; font-size:15px; font-weight:800; color:#1D3F1E; text-align:right;">${formatInrAmount(order.total)}</td></tr>`,
  ].join('');

  return `
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:14px 0 18px;">
      <tbody>
        ${rows}
        ${summaryRows}
      </tbody>
    </table>
  `;
}

/**
 * Authoritative guard ensuring order confirmation emails are never sent
 * for test, unpaid, unconfirmed, or cancelled orders.
 */
export function shouldSendOrderConfirmedEmail(order: Order | null | undefined): boolean {
  if (!order) return false;
  if (order.isTestOrder || order.isDemoOrder) return false;
  const email = order.customerEmail?.trim();
  if (!email || !email.includes('@')) return false;

  const status = (order.status ?? '').trim();
  if (status === 'Awaiting Payment' || status === 'Cancelled') return false;

  const paymentStatus = order.payment?.paymentStatus ?? order.paymentStatus;
  if (paymentStatus !== 'Paid' && paymentStatus !== 'Partially Refunded' && paymentStatus !== 'Refunded') {
    return false;
  }

  if (order.payment?.gatewayStatus) {
    const gw = order.payment.gatewayStatus.toUpperCase();
    if (gw === 'PENDING' || gw === 'ACTIVE' || gw === 'FAILED' || gw === 'CANCELLED' || gw === 'USER_DROPPED' || gw === 'CREATED') {
      return false;
    }
  }

  return true;
}

export function buildOrderConfirmedEmail(
  params: EmailBrandContext & {
    order: Order;
    discountRupees?: number;
    estimatedDeliveryDate?: string;
  }
): EmailMessageContent {
  const { order, storeName, supportEmail, supportPhone, supportHours, baseUrl } = params;
  const origin = resolveEmailPublicBaseUrl(baseUrl);
  const customerName = getSafeOrderCustomerName(order);
  const safeOrderId = sanitizeHeaderText(order.id);
  const orderDateTime = formatEmailDateTime(order.createdAt, order.placedAt);
  const actualPaymentStatus = order.payment?.paymentStatus ?? order.paymentStatus ?? 'Paid';
  const estimatedDelivery = params.estimatedDeliveryDate?.trim();

  const itemsText = order.items
    .map(
      (item) =>
        `- ${item.name} (${item.packSize}) x ${item.quantity} (${formatInrAmount(item.unitPrice)} each): ${formatInrAmount(item.unitPrice * item.quantity)}`
    )
    .join('\n');

  const bodyHtml = `
    <p style="margin:0 0 12px; color:#374151; font-size:14px; line-height:1.5;">Hi ${escapeEmailHtml(customerName)},</p>
    <p style="margin:0 0 14px; color:#374151; font-size:14px; line-height:1.6;">
      Thank you for shopping with ${escapeEmailHtml(storeName)}! We have verified your payment and your order
      <strong>#${escapeEmailHtml(safeOrderId)}</strong> is confirmed and being prepared for dispatch.
    </p>
    ${renderKeyValueCardHtml('Order Details', [
      { label: 'Order ID', value: `#${safeOrderId}`, mono: true, emphasize: true },
      { label: 'Order Date & Time', value: orderDateTime },
      { label: 'Payment Method', value: order.paymentMethod },
      { label: 'Payment Status', value: actualPaymentStatus, emphasize: true },
      ...(estimatedDelivery ? [{ label: 'Estimated Delivery', value: estimatedDelivery }] : []),
    ])}
    <p style="margin:18px 0 4px; font-size:11px; font-weight:700; letter-spacing:0.07em; text-transform:uppercase; color:#3A6B35;">Items Ordered</p>
    ${renderOrderItemsTable(order, {
      baseUrl: origin,
      showImages: true,
      discountRupees: params.discountRupees,
      totalLabel: actualPaymentStatus === 'Paid' ? 'Total Paid' : 'Order Total',
    })}
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#FBF9F4; border:1px solid #EAE5D9; border-radius:12px; margin:16px 0;">
      <tr>
        <td style="padding:14px 16px; font-size:13px; color:#374151; line-height:1.55;">
          <p style="margin:0 0 6px; font-size:11px; font-weight:700; letter-spacing:0.07em; text-transform:uppercase; color:#3A6B35;">Delivery Address</p>
          <strong>${escapeEmailHtml(order.address.fullName)}</strong> &middot; ${escapeEmailHtml(order.address.phone)}<br/>
          ${escapeEmailHtml(order.address.houseBuilding)}, ${escapeEmailHtml(order.address.streetArea)}${order.address.landmark ? `, ${escapeEmailHtml(order.address.landmark)}` : ''}<br/>
          ${escapeEmailHtml(order.address.city)}, ${escapeEmailHtml(order.address.state)} &mdash; ${escapeEmailHtml(order.address.pincode)}
        </td>
      </tr>
    </table>
    ${renderPrimaryButtonHtml('View My Order', `${origin}/orders`)}
  `;

  const discount = Math.max(0, params.discountRupees ?? 0);
  const textLines = [
    `Hi ${customerName},`,
    '',
    `Your order #${safeOrderId} has been confirmed!`,
    `Order Date & Time: ${orderDateTime}`,
    `Payment Method: ${order.paymentMethod}`,
    `Payment Status: ${actualPaymentStatus}`,
    ...(estimatedDelivery ? [`Estimated Delivery: ${estimatedDelivery}`] : []),
    '',
    'Items:',
    itemsText,
    '',
    `Subtotal: ${formatInrAmount(order.subtotal)}`,
    `Delivery Charges: ${order.deliveryFee === 0 ? 'Free' : formatInrAmount(order.deliveryFee)}`,
    ...(order.handlingFee && order.handlingFee > 0 ? [`Handling Fee: ${formatInrAmount(order.handlingFee)}`] : []),
    ...(discount > 0 ? [`Discount: -${formatInrAmount(discount)}`] : []),
    `Final Total: ${formatInrAmount(order.total)}`,
    '',
    `Delivery Address: ${order.address.fullName}, ${order.address.houseBuilding}, ${order.address.streetArea}, ${order.address.city}, ${order.address.state} - ${order.address.pincode} (${order.address.phone})`,
    '',
    `View My Order: ${origin}/orders`,
    `Support: ${supportEmail}${supportPhone ? ` | ${supportPhone}` : ''}`,
  ];

  return {
    subject: `Order Confirmed #${safeOrderId} — ${sanitizeHeaderText(storeName)}`,
    text: textLines.join('\n'),
    html: wrapBrandedEmailHtml({
      storeName,
      heading: 'Your Order Has Been Confirmed',
      preheader: `Thank you! Order #${safeOrderId} (${formatInrAmount(order.total)}) is confirmed.`,
      bodyHtml,
      supportEmail,
      supportPhone,
      supportHours,
      baseUrl: origin,
      badgeLabel: 'Order Confirmed',
      badgeTone: 'green',
      accentColor: '#1D3F1E',
    }),
  };
}

export function buildOrderDispatchedEmail(
  params: EmailBrandContext & {
    order: Order;
    estimatedDeliveryDate?: string;
    isTrackingUpdate?: boolean;
  }
): EmailMessageContent {
  const { order, storeName, supportEmail, supportPhone, supportHours, baseUrl } = params;
  const origin = resolveEmailPublicBaseUrl(baseUrl);
  const customerName = getSafeOrderCustomerName(order);
  const safeOrderId = sanitizeHeaderText(order.id);
  const dispatchDate = formatEmailDateOnly(order.dispatchedAt || order.updatedAt || order.placedAt);
  const courier = order.trackingCourier?.trim() || '';
  const trackingNumber = order.trackingNumber?.trim() || '';
  const safeTrackingUrl = sanitizeEmailHttpUrl(order.trackingUrl);
  const estimatedDelivery = params.estimatedDeliveryDate?.trim();
  const heading = params.isTrackingUpdate
    ? 'Updated Tracking Details for Your Order'
    : 'Your Order Has Been Dispatched!';

  const trackingRows = [
    { label: 'Order ID', value: `#${safeOrderId}`, mono: true, emphasize: true },
    ...(dispatchDate ? [{ label: 'Dispatch Date', value: dispatchDate }] : []),
    ...(courier ? [{ label: 'Delivery Partner', value: courier }] : []),
    ...(trackingNumber ? [{ label: 'Tracking ID', value: trackingNumber, mono: true }] : []),
    ...(estimatedDelivery ? [{ label: 'Estimated Delivery', value: estimatedDelivery }] : []),
  ];

  const trackingUrlNoteHtml = safeTrackingUrl
    ? `<p style="margin:8px 0 0; font-size:12px; color:#4B5563; line-height:1.5; word-break:break-all;">
        Tracking Link: <a href="${escapeEmailHtml(safeTrackingUrl)}" target="_blank" rel="noopener noreferrer" style="color:#3A6B35; font-weight:600;">${escapeEmailHtml(safeTrackingUrl)}</a>
      </p>`
    : '';

  const bodyHtml = `
    <p style="margin:0 0 12px; color:#374151; font-size:14px; line-height:1.5;">Hi ${escapeEmailHtml(customerName)},</p>
    <p style="margin:0 0 14px; color:#374151; font-size:14px; line-height:1.6;">
      ${
        params.isTrackingUpdate
          ? `We have updated the shipment tracking details for your ${escapeEmailHtml(storeName)} order <strong>#${escapeEmailHtml(safeOrderId)}</strong>.`
          : `Good news! Your ${escapeEmailHtml(storeName)} order <strong>#${escapeEmailHtml(safeOrderId)}</strong> has been dispatched and is on its way to you.`
      }
    </p>
    ${renderKeyValueCardHtml('Shipment & Tracking', trackingRows, 'soft')}
    ${trackingUrlNoteHtml}
    ${
      safeTrackingUrl
        ? renderPrimaryButtonHtml('Track Your Order', safeTrackingUrl)
        : renderPrimaryButtonHtml('View My Order', `${origin}/orders`)
    }
    <p style="margin:20px 0 4px; font-size:11px; font-weight:700; letter-spacing:0.07em; text-transform:uppercase; color:#3A6B35;">Items in This Shipment</p>
    ${renderOrderItemsTable(order, {
      baseUrl: origin,
      showImages: true,
      totalLabel: 'Order Total',
    })}
  `;

  const trackingTextLines = [
    `Order ID: #${safeOrderId}`,
    ...(dispatchDate ? [`Dispatch Date: ${dispatchDate}`] : []),
    ...(courier ? [`Delivery Partner: ${courier}`] : []),
    ...(trackingNumber ? [`Tracking ID: ${trackingNumber}`] : []),
    ...(safeTrackingUrl ? [`Track Your Order: ${safeTrackingUrl}`] : [`View My Order: ${origin}/orders`]),
    ...(estimatedDelivery ? [`Estimated Delivery: ${estimatedDelivery}`] : []),
  ];

  return {
    subject: params.isTrackingUpdate
      ? `Updated Tracking for Order #${safeOrderId} — ${sanitizeHeaderText(storeName)}`
      : `Order Dispatched #${safeOrderId} — ${sanitizeHeaderText(storeName)}`,
    text: `Hi ${customerName},\n\n${params.isTrackingUpdate ? `We have updated the tracking details for your order #${safeOrderId}.` : `Good news! Your order #${safeOrderId} has been dispatched.`}\n\n${trackingTextLines.join('\n')}\n\nSupport: ${supportEmail}${supportPhone ? ` | ${supportPhone}` : ''}`,
    html: wrapBrandedEmailHtml({
      storeName,
      heading,
      preheader: params.isTrackingUpdate
        ? `Updated tracking details for order #${safeOrderId}.`
        : `Your order #${safeOrderId} is on its way!`,
      bodyHtml,
      supportEmail,
      supportPhone,
      supportHours,
      baseUrl: origin,
      badgeLabel: params.isTrackingUpdate ? 'Tracking Updated' : 'Dispatched',
      badgeTone: 'blue',
      accentColor: '#1E40AF',
    }),
  };
}

export function buildOrderCancelledEmail(
  params: EmailBrandContext & {
    order: Order;
    reason?: string;
    refundId?: string;
    refundAmountRupees?: number;
    refundSettled?: boolean;
  }
): EmailMessageContent {
  const { order, reason, refundId, refundAmountRupees, refundSettled, storeName, supportEmail, supportPhone, supportHours, baseUrl } = params;
  const origin = resolveEmailPublicBaseUrl(baseUrl);
  const customerName = getSafeOrderCustomerName(order);
  const safeOrderId = sanitizeHeaderText(order.id);
  const cleanReason = reason?.trim() || order.cancellationReason?.trim() || 'Cancelled as requested.';
  const hasRefund = Boolean(refundId && refundAmountRupees && refundAmountRupees > 0);
  const refundHeading = refundSettled ? 'Refund Processed' : 'Refund Initiated';

  const refundCardHtml = hasRefund
    ? renderKeyValueCardHtml(
        refundHeading,
        [
          { label: 'Refund Amount', value: formatInrAmount(refundAmountRupees!), emphasize: true },
          { label: 'Refund ID', value: refundId!, mono: true },
          { label: 'Payment Method', value: order.paymentMethod },
          { label: 'Status', value: refundSettled ? 'Full Refund Processed' : 'Initiated (Processing)' },
        ],
        'soft'
      )
    : '';

  const bodyHtml = `
    <p style="margin:0 0 12px; color:#374151; font-size:14px; line-height:1.5;">Hi ${escapeEmailHtml(customerName)},</p>
    <p style="margin:0 0 14px; color:#374151; font-size:14px; line-height:1.6;">
      Your order <strong>#${escapeEmailHtml(safeOrderId)}</strong> has been cancelled.
    </p>
    ${renderKeyValueCardHtml('Cancellation Details', [
      { label: 'Order ID', value: `#${safeOrderId}`, mono: true, emphasize: true },
      { label: 'Reason', value: cleanReason },
    ])}
    ${refundCardHtml}
    ${
      hasRefund
        ? `<p style="margin:12px 0 0; font-size:13px; color:#4B5563; line-height:1.55;">
            ${
              refundSettled
                ? 'Your refund has been confirmed by our payment partner. Depending on your bank or UPI provider, credits typically appear within 5–7 business days.'
                : 'Your refund request has been submitted and is currently being processed. We will send another email as soon as it is confirmed.'
            }
          </p>`
        : ''
    }
    ${renderPrimaryButtonHtml('View My Orders', `${origin}/orders`)}
  `;

  return {
    subject: `Order Cancelled #${safeOrderId} — ${sanitizeHeaderText(storeName)}`,
    text: `Hi ${customerName},\n\nYour order #${safeOrderId} has been cancelled.\nReason: ${cleanReason}${hasRefund ? `\n${refundHeading}: ${formatInrAmount(refundAmountRupees!)} (Refund ID: ${refundId})` : ''}\n\nView My Orders: ${origin}/orders\nSupport: ${supportEmail}`,
    html: wrapBrandedEmailHtml({
      storeName,
      heading: `Order Cancelled (#${safeOrderId})`,
      preheader: `Update regarding your cancelled order #${safeOrderId}.`,
      bodyHtml,
      supportEmail,
      supportPhone,
      supportHours,
      baseUrl: origin,
      badgeLabel: 'Cancelled',
      badgeTone: 'red',
      accentColor: '#991B1B',
    }),
  };
}

export type RefundEmailStatusLabel =
  | 'Full Refund Initiated'
  | 'Full Refund Processed'
  | 'Full Refund Failed'
  | 'Partial Refund Initiated'
  | 'Partial Refund Processed'
  | 'Partial Refund Failed';

export type RefundEmailBucket = 'initiated' | 'processed' | 'failed';

/**
 * Computes consistent customer email status label (distinguishing Full vs Partial
 * in every state), dedup bucket, and dedup key across manual refund initiation,
 * manual reconciliation, and Cashfree webhooks.
 */
export function resolveRefundEmailNotification(params: {
  orderId: string;
  refundId: string;
  entryStatus: 'PENDING' | 'ONHOLD' | 'SUCCESS' | 'FAILED' | 'CANCELLED';
  totalOrderAmountPaise: number;
  refundRecords?: readonly { refundId?: string; status: string; amountPaise: number }[];
  fallbackSettledPaise?: number;
  entryAmountPaise?: number;
}): {
  statusLabel: RefundEmailStatusLabel;
  emailBucket: RefundEmailBucket;
  isPartial: boolean;
  dedupKey: string;
  eventName: string;
} {
  const safeTotal = Math.max(0, Math.round(params.totalOrderAmountPaise));
  const records = Array.isArray(params.refundRecords) ? params.refundRecords : [];
  const matchingEntry = records.find((r) => r.refundId === params.refundId);
  const entryAmount = Math.max(
    0,
    Math.round(params.entryAmountPaise ?? matchingEntry?.amountPaise ?? 0)
  );

  const settledPaise =
    records.length > 0
      ? records.reduce(
          (sum, entry) =>
            entry.status === 'SUCCESS'
              ? sum + Math.max(0, Math.round(entry.amountPaise))
              : sum,
          0
        )
      : Math.max(0, Math.round(params.fallbackSettledPaise ?? 0));

  let isPartial = false;
  let statusLabel: RefundEmailStatusLabel;
  let emailBucket: RefundEmailBucket;

  if (params.entryStatus === 'FAILED' || params.entryStatus === 'CANCELLED') {
    emailBucket = 'failed';
    const expectedTotalWithThis =
      entryAmount > 0 ? settledPaise + entryAmount : settledPaise;
    isPartial = safeTotal > 0 && expectedTotalWithThis > 0 && expectedTotalWithThis < safeTotal;
    statusLabel = isPartial ? 'Partial Refund Failed' : 'Full Refund Failed';
  } else if (params.entryStatus === 'SUCCESS') {
    emailBucket = 'processed';
    isPartial = safeTotal > 0 && settledPaise < safeTotal;
    statusLabel = isPartial ? 'Partial Refund Processed' : 'Full Refund Processed';
  } else {
    // PENDING or ONHOLD — never report as Processed
    emailBucket = 'initiated';
    const activePaise =
      records.length > 0
        ? records.reduce(
            (sum, entry) =>
              entry.status === 'SUCCESS' ||
              entry.status === 'PENDING' ||
              entry.status === 'ONHOLD'
                ? sum + Math.max(0, Math.round(entry.amountPaise))
                : sum,
            0
          )
        : settledPaise + entryAmount;
    isPartial = safeTotal > 0 && activePaise > 0 && activePaise < safeTotal;
    statusLabel = isPartial ? 'Partial Refund Initiated' : 'Full Refund Initiated';
  }

  return {
    statusLabel,
    emailBucket,
    isPartial,
    dedupKey: `email:refund:${params.orderId}:${params.refundId}:${emailBucket}`,
    eventName: `email.refund_${emailBucket}`,
  };
}

function normalizeRefundEmailStatusLabel(rawStatus: string): RefundEmailStatusLabel {
  switch (rawStatus) {
    case 'Full Refund Initiated':
    case 'Full Refund Processed':
    case 'Full Refund Failed':
    case 'Partial Refund Initiated':
    case 'Partial Refund Processed':
    case 'Partial Refund Failed':
      return rawStatus;
    case 'Processed':
      return 'Full Refund Processed';
    case 'Partially Processed':
      return 'Partial Refund Processed';
    case 'Failed':
      return 'Full Refund Failed';
    default:
      return 'Full Refund Initiated';
  }
}

export function buildRefundUpdateEmail(
  params: EmailBrandContext & {
    order: Order;
    refundId: string;
    amountRupees: number;
    refundStatus: string;
    reason?: string;
    arn?: string | null;
  }
): EmailMessageContent {
  const {
    order,
    refundId,
    amountRupees,
    refundStatus,
    reason,
    arn,
    storeName,
    supportEmail,
    supportPhone,
    supportHours,
    baseUrl,
  } = params;
  const origin = resolveEmailPublicBaseUrl(baseUrl);
  const customerName = getSafeOrderCustomerName(order);
  const safeOrderId = sanitizeHeaderText(order.id);
  const formattedAmount = formatInrAmount(amountRupees);
  const statusLabel = normalizeRefundEmailStatusLabel(refundStatus);
  const isProcessed =
    statusLabel === 'Full Refund Processed' || statusLabel === 'Partial Refund Processed';
  const isFailed =
    statusLabel === 'Full Refund Failed' || statusLabel === 'Partial Refund Failed';
  const isPartial = statusLabel.startsWith('Partial Refund');

  const heading = isFailed
    ? 'Your Refund Could Not Be Processed'
    : isProcessed
      ? 'Your Refund Has Been Processed'
      : 'Your Refund Has Been Initiated';

  const badgeTone: EmailBadgeTone = isFailed ? 'red' : isProcessed ? 'green' : 'amber';
  const accentColor = isFailed ? '#991B1B' : isProcessed ? '#166534' : '#B45309';

  const introHtml = isFailed
    ? `We are sorry, but the ${isPartial ? 'partial refund' : 'full refund'} attempt of <strong>${formattedAmount}</strong> for your order <strong>#${escapeEmailHtml(safeOrderId)}</strong> could not be completed by the payment bank.`
    : isProcessed
      ? `Your ${isPartial ? 'partial refund' : 'full refund'} of <strong>${formattedAmount}</strong> for order <strong>#${escapeEmailHtml(safeOrderId)}</strong> has been successfully processed.`
      : `Your ${isPartial ? 'partial refund' : 'full refund'} request of <strong>${formattedAmount}</strong> for order <strong>#${escapeEmailHtml(safeOrderId)}</strong> has been accepted and is currently being processed. It has not been completed yet—we will notify you once it is confirmed.`;

  const detailRows = [
    { label: 'Order ID', value: `#${safeOrderId}`, mono: true, emphasize: true },
    {
      label: isProcessed ? 'Refunded Amount' : 'Refund Amount',
      value: formattedAmount,
      emphasize: true,
    },
    { label: 'Refund ID', value: refundId, mono: true },
    { label: 'Original Payment Method', value: order.paymentMethod },
    { label: 'Refund Status', value: statusLabel },
    ...(isProcessed && arn?.trim()
      ? [{ label: 'Bank Reference (ARN)', value: arn.trim(), mono: true }]
      : []),
    ...(reason?.trim() ? [{ label: 'Note', value: reason.trim() }] : []),
  ];

  const followUpText = isFailed
    ? `Your refundable balance remains intact. Please reach out to ${supportEmail} if you have questions, and our team can help re-initiate the refund.`
    : isProcessed
      ? 'Depending on your bank or UPI provider, the refunded amount typically appears in your original payment account within 5–7 business days.'
      : 'Your refund is still in progress with our payment partner and your bank. Please allow time for confirmation; we will email you again as soon as it is confirmed.';

  const bodyHtml = `
    <p style="margin:0 0 12px; color:#374151; font-size:14px; line-height:1.5;">Hi ${escapeEmailHtml(customerName)},</p>
    <p style="margin:0 0 14px; color:#374151; font-size:14px; line-height:1.6;">
      ${introHtml}
    </p>
    ${renderKeyValueCardHtml('Refund Summary', detailRows, 'soft')}
    <p style="margin:12px 0 0; color:#4B5563; font-size:13px; line-height:1.55;">
      ${escapeEmailHtml(followUpText)}
    </p>
    ${renderPrimaryButtonHtml('View Order Details', `${origin}/orders`)}
  `;

  const plainIntro = isFailed
    ? `A ${isPartial ? 'partial refund' : 'full refund'} attempt of ${formattedAmount} for order #${safeOrderId} could not be completed by the payment bank (Refund ID: ${refundId}).`
    : isProcessed
      ? `Your ${isPartial ? 'partial refund' : 'full refund'} of ${formattedAmount} for order #${safeOrderId} has been successfully processed (Refund ID: ${refundId}).`
      : `Your ${isPartial ? 'partial refund' : 'full refund'} of ${formattedAmount} for order #${safeOrderId} has been initiated and is currently being processed. It has not been completed yet (Refund ID: ${refundId}).`;

  const plainText = [
    `Hi ${customerName},`,
    '',
    plainIntro,
    '',
    `Order ID: #${safeOrderId}`,
    `Refund Status: ${statusLabel}`,
    `Refund Amount: ${formattedAmount}`,
    `Refund ID: ${refundId}`,
    `Original Payment Method: ${order.paymentMethod}`,
    ...(isProcessed && arn?.trim() ? [`Bank Reference (ARN): ${arn.trim()}`] : []),
    ...(reason?.trim() ? [`Note: ${reason.trim()}`] : []),
    '',
    followUpText,
    '',
    `View Order Details: ${origin}/orders`,
    `Support: ${supportEmail}`,
  ].join('\n');

  return {
    subject: `${statusLabel} for Order #${safeOrderId} — ${sanitizeHeaderText(storeName)}`,
    text: plainText,
    html: wrapBrandedEmailHtml({
      storeName,
      heading,
      preheader: `${statusLabel}: ${formattedAmount} for order #${safeOrderId}.`,
      bodyHtml,
      supportEmail,
      supportPhone,
      supportHours,
      baseUrl: origin,
      badgeLabel: statusLabel,
      badgeTone,
      accentColor,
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
      replyTo: resolveSmtpReplyToAddress(),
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
