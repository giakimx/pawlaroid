import nodemailer from 'nodemailer';
import sharp from 'sharp';
import { designNumber, maxArtworkBytes } from './order-artwork.mjs';
import { mapCheckoutLines } from './src/checkout-batches.js';
import { money, product } from './src/config.js';

const sender = 'hey.pawlaroid@gmail.com';
const orderSender = 'orders@pawlaroid.co';
const addressPattern = /^[^\s<>()\[\],;:"\\@]+@[^\s<>()\[\],;:"\\@]+$/u;
const stripePayments = 'https://dashboard.stripe.com/acct_1UkCbfPrpbAZw2mt/payments';
const productionImages = 'https://vercel.com/giakimx-6477s-projects/pawlaroid/stores/blob/store_m8ovW5H0hNd7bRIf/manage-blobs?directory=checkout%2Flive';

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character]);
}

export function confirmationMessage(id, receipt, receiptUrl, thumbnails = [], fulfillmentFolder = null) {
  const confirmationTitle = receipt.total === 0 ? 'Order confirmed' : 'Payment received';
  const title = fulfillmentFolder ? 'New order ready for production' : confirmationTitle;
  const attachments = [];
  const lines = receipt.items.map(({ size, orientation, quantity, color, unitPrice }, index) => {
    const number = designNumber(index);
    const thumbnail = thumbnails[index];
    const cid = `tee-preview-${number}@pawlaroid.co`;
    if (thumbnail) attachments.push({ filename: `design-${number}-preview.jpg`, content: thumbnail, contentType: 'image/jpeg', cid });
    return {
      details: `${color} · Size ${size} · ${orientation === 'vertical' ? 'Vertical' : 'Horizontal'} · Qty ${quantity}`,
      price: money(unitPrice * quantity),
      preview: thumbnail ? `<td width="64" valign="top" style="padding:0 12px 0 0"><img src="cid:${cid}" width="64" height="64" alt="Design ${number} tee preview" style="display:block;width:64px;height:64px;background:#fff;border:0"></td>` : '',
    };
  });
  const totals = [
    ['Subtotal', money(receipt.subtotal)],
    ...(receipt.discount > 0 ? [['Discount', `−${money(receipt.discount)}`]] : []),
    ['Shipping', receipt.shipping === 0 ? 'Free' : money(receipt.shipping)],
    ['Tax', receipt.tax === null ? 'Included' : money(receipt.tax)],
    ['Order total', money(receipt.total)],
  ];
  const next = fulfillmentFolder
    ? `Open ${fulfillmentFolder}/ in Production images to find the artwork and fulfillment sheet.`
    : 'We’ll process your order within one business day and email you when it ships. Please allow at least two weeks for personalization and delivery.';
  const links = fulfillmentFolder
    ? [['Stripe payment', stripePayments], ['Production images', productionImages]]
    : [['View your order', receiptUrl]];
  const support = fulfillmentFolder ? '' : `Questions? Reply to this email or contact <a href="mailto:${sender}" style="color:#191815">${sender}</a>.`;
  const html = `<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body style="margin:0;color:#191815;background:#fff;font:16px/1.5 Arial,sans-serif">
    <div style="max-width:600px;margin:0 auto;padding:32px 20px">
      <p style="margin:0 0 20px;font-weight:bold">Pawlaroid</p>
      <h1 style="margin:0;font-size:34px;font-weight:400;line-height:1.15">${title}!</h1>
      <p style="margin:8px 0 24px">Order number <strong>#${escapeHtml(receipt.number)}</strong></p>
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f2f2f2;border:1px solid #191815">
        <tr><td colspan="2" style="padding:16px 16px 4px;font-size:22px">Order summary</td></tr>
        ${lines.map(line => `<tr><td style="padding:12px 16px;border-bottom:1px solid #d8d8d8"><table role="presentation" cellspacing="0" cellpadding="0"><tr>${line.preview}<td valign="middle">${escapeHtml(product.name)}<br><span style="font-size:14px;color:#5e5550">${escapeHtml(line.details)}</span></td></tr></table></td><td align="right" valign="top" style="padding:12px 16px 12px 0;border-bottom:1px solid #d8d8d8;white-space:nowrap">${line.price}</td></tr>`).join('')}
        ${totals.map(([label, value], index) => {
          const style = index === totals.length - 1 ? 'padding:12px 16px;font-weight:bold;border-top:1px solid #d8d8d8' : 'padding:4px 16px';
          return `<tr><td style="${style}">${label}</td><td align="right" style="${style}">${value}</td></tr>`;
        }).join('')}
      </table>
      <p style="margin:24px 0">${escapeHtml(next)}</p>
      <p>${links.map(([label, url]) => `<a href="${escapeHtml(url)}" style="display:inline-block;${fulfillmentFolder ? 'margin:0 8px 8px 0;' : ''}padding:13px 19px;background:#080a25;color:#fff;text-decoration:none;font-weight:bold">${label}</a>`).join(' ')}</p>
      ${support ? `<p>${support}</p>` : ''}
    </div></body></html>`;
  return {
    from: { name: 'Pawlaroid', address: sender },
    to: { address: fulfillmentFolder ? sender : receipt.customer.email, name: '' },
    replyTo: sender,
    messageId: `<${fulfillmentFolder ? 'fulfillment' : 'order'}-${id}@pawlaroid.co>`,
    subject: fulfillmentFolder ? `Pawlaroid order #${receipt.number} is ready for production` : `${title} for Pawlaroid order #${receipt.number}`,
    text: [title + '!', `Order number #${receipt.number}`, '', 'Order summary',
      ...lines.map(line => `${product.name} · ${line.details} · ${line.price}`), '',
      ...totals.map(([label, value]) => `${label} ${value}`), '', next, '',
      ...links.map(([label, url]) => `${label}: ${url}`),
      ...(fulfillmentFolder ? [] : ['', `Questions? ${sender}`])].join('\n'),
    html,
    attachments,
  };
}

function smtpTransport(host, user, pass) {
  return nodemailer.createTransport({
    host, port: 465, secure: true,
    auth: { user, pass },
    connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 15_000,
    disableFileAccess: true, disableUrlAccess: true,
  });
}

export function gmailTransport(password) {
  return smtpTransport('smtp.gmail.com', sender, password.replace(/\s/g, ''));
}

export function resendTransport(apiKey) {
  const transport = smtpTransport('smtp.resend.com', 'resend', apiKey.trim());
  return {
    sendMail(message) {
      return transport.sendMail({ ...message, from: { ...message.from, address: orderSender } });
    },
  };
}

async function sendOnce(storage, transport, id, type, message) {
  const sent = `${type}/${id}.sent.json`;
  if (await storage.has(sent)) return true;
  const claim = `${type}/${id}.claim.json`;
  if (!await storage.writeOnce(claim, JSON.stringify({ startedAt: new Date().toISOString() }))) return false;

  try {
    await transport.sendMail(await message());
  } catch (error) {
    // Explicit rejection or failure before SMTP DATA is safe to retry. Keep the claim if the provider may have accepted the message.
    if (error.responseCode >= 400 || ['CONN', 'EHLO', 'HELO', 'STARTTLS', 'AUTH', 'MAIL FROM', 'RCPT TO'].includes(error.command)) {
      await storage.remove([claim]);
    }
    throw new Error(`SMTP ${type} failed for order ${id} (${error.code ?? 'unknown SMTP error'}).`);
  }
  await storage.writeOnce(sent, JSON.stringify({ sentAt: new Date().toISOString() }));
  return true;
}

function readThumbnails(storage, id, artworkItems) {
  return mapCheckoutLines(artworkItems, async (item, index) => {
    if (!item.preview?.path) return null;
    try {
      const bytes = await storage.read(item.preview.path, maxArtworkBytes('preview'));
      if (!bytes) return null;
      return await sharp(bytes, { limitInputPixels: product.mockup.archivePixels ** 2 })
        .flatten({ background: '#ffffff' }).resize(128, 128, { fit: 'contain', background: '#ffffff' }).jpeg({ quality: 82 }).toBuffer();
    } catch (error) {
      console.warn(`Unable to render confirmation thumbnail for order ${id}, design ${designNumber(index)}.`, error.code ?? 'preview error');
      return null;
    }
  });
}

export async function sendOrderConfirmation(storage, transport, id, receipt, receiptUrl, artworkItems = [], fulfillmentFolder = null, fulfillmentTransport = transport) {
  let thumbnails;
  const makeMessage = async folder => confirmationMessage(id, receipt, receiptUrl,
    await (thumbnails ??= readThumbnails(storage, id, artworkItems)), folder);
  const deliveries = [addressPattern.test(receipt.customer.email ?? '')
    ? sendOnce(storage, transport, id, 'customer-confirmation', makeMessage)
    : Promise.reject(new Error('Checkout is missing a valid confirmation email address.'))];
  if (fulfillmentFolder) {
    deliveries.push(sendOnce(storage, fulfillmentTransport, id, 'fulfillment-notification', () => makeMessage(fulfillmentFolder)));
  }
  const results = await Promise.allSettled(deliveries);
  for (const result of results) {
    if (result.status === 'rejected') throw result.reason;
  }
  return results.every(result => result.value);
}
