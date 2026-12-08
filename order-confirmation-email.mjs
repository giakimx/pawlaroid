import nodemailer from 'nodemailer';
import { money, product } from './src/config.js';

const sender = 'hey.pawlaroid@gmail.com';
const addressPattern = /^[^\s<>()\[\],;:"\\@]+@[^\s<>()\[\],;:"\\@]+$/u;

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character]);
}

export function confirmationMessage(id, receipt, receiptUrl) {
  const title = receipt.total === 0 ? 'Order confirmed' : 'Payment received';
  const lines = receipt.items.map(({ size, orientation, quantity, color, unitPrice }) => ({
    details: `${color} · Size ${size} · ${orientation === 'vertical' ? 'Vertical' : 'Horizontal'} · Qty ${quantity}`,
    price: money(unitPrice * quantity),
  }));
  const totals = [
    ['Subtotal', money(receipt.subtotal)],
    ...(receipt.discount > 0 ? [['Discount', `−${money(receipt.discount)}`]] : []),
    ['Shipping', receipt.shipping === 0 ? 'Free' : money(receipt.shipping)],
    ['Tax', receipt.tax === null ? 'Included' : money(receipt.tax)],
    ['Order total', money(receipt.total)],
  ];
  const next = 'We’ll process your order within one business day and email you when it ships. Please allow at least two weeks for personalization and delivery.';
  const html = `<!doctype html><html lang="en"><body style="margin:0;color:#191815;background:#fff;font:16px/1.5 Arial,sans-serif">
    <div style="max-width:600px;margin:0 auto;padding:32px 20px">
      <p style="margin:0 0 20px;font-weight:bold">Pawlaroid</p>
      <h1 style="margin:0;font-size:34px;font-weight:400;line-height:1.15">${title}!</h1>
      <p style="margin:8px 0 24px">Order number <strong>#${escapeHtml(receipt.number)}</strong></p>
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f2f2f2;border:1px solid #191815">
        <tr><td colspan="2" style="padding:16px 16px 4px;font-size:22px">Order summary</td></tr>
        ${lines.map(line => `<tr><td style="padding:12px 16px;border-bottom:1px solid #d8d8d8">${escapeHtml(product.name)}<br><span style="font-size:14px;color:#5e5550">${escapeHtml(line.details)}</span></td><td align="right" valign="top" style="padding:12px 16px;border-bottom:1px solid #d8d8d8;white-space:nowrap">${line.price}</td></tr>`).join('')}
        ${totals.map(([label, value], index) => {
          const style = index === totals.length - 1 ? 'padding:12px 16px;font-weight:bold;border-top:1px solid #d8d8d8' : 'padding:4px 16px';
          return `<tr><td style="${style}">${label}</td><td align="right" style="${style}">${value}</td></tr>`;
        }).join('')}
      </table>
      <p style="margin:24px 0">${escapeHtml(next)}</p>
      <p><a href="${escapeHtml(receiptUrl)}" style="display:inline-block;padding:13px 19px;background:#080a25;color:#fff;text-decoration:none;font-weight:bold">View your order</a></p>
      <p>Questions? Reply to this email or contact <a href="mailto:${sender}" style="color:#191815">${sender}</a>.</p>
    </div></body></html>`;
  return {
    from: { name: 'Pawlaroid', address: sender },
    to: { address: receipt.customer.email, name: '' },
    replyTo: sender,
    messageId: `<order-${id}@pawlaroid.co>`,
    subject: `${title} for Pawlaroid order #${receipt.number}`,
    text: [title + '!', `Order number #${receipt.number}`, '', 'Order summary',
      ...lines.map(line => `${product.name} · ${line.details} · ${line.price}`), '',
      ...totals.map(([label, value]) => `${label} ${value}`), '', next, '', `View your order: ${receiptUrl}`, '', `Questions? ${sender}`].join('\n'),
    html,
  };
}

export function gmailTransport(password) {
  return nodemailer.createTransport({
    host: 'smtp.gmail.com', port: 465, secure: true,
    auth: { user: sender, pass: password.replace(/\s/g, '') },
    connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 15_000,
    disableFileAccess: true, disableUrlAccess: true,
  });
}

export async function sendOrderConfirmation(storage, transport, id, receipt, receiptUrl) {
  if (!addressPattern.test(receipt.customer.email ?? '')) throw new Error('Checkout is missing a valid confirmation email address.');
  const sent = `customer-confirmation/${id}.sent.json`;
  if (await storage.has(sent)) return true;
  const claim = `customer-confirmation/${id}.claim.json`;
  if (!await storage.writeOnce(claim, JSON.stringify({ startedAt: new Date().toISOString() }))) return false;

  try {
    await transport.sendMail(confirmationMessage(id, receipt, receiptUrl));
  } catch (error) {
    // Explicit rejection or failure before SMTP DATA is safe to retry. Keep the claim if Gmail may have accepted the message.
    if (error.responseCode >= 400 || ['CONN', 'EHLO', 'HELO', 'STARTTLS', 'AUTH', 'MAIL FROM', 'RCPT TO'].includes(error.command)) {
      await storage.remove([claim]);
    }
    throw new Error(`Gmail confirmation failed for order ${id} (${error.code ?? 'unknown SMTP error'}).`);
  }
  await storage.writeOnce(sent, JSON.stringify({ sentAt: new Date().toISOString() }));
  return true;
}
