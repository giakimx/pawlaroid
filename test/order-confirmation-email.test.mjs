import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import nodemailer from 'nodemailer';
import sharp from 'sharp';
import { filesystemOrderStorage } from '../order-artwork.mjs';
import { confirmationMessage, sendOrderConfirmation } from '../order-confirmation-email.mjs';

const id = 'a'.repeat(64);
const receiptUrl = 'https://pawlaroid.co/order/success?order=' + id + '&session_id=cs_test_sample';
const receipt = {
  number: '2612081619-gig',
  customer: { email: 'customer@example.com', address: '101 Private Street', phone: '3135550100' },
  items: [{ color: 'White', size: 'L', orientation: 'horizontal', quantity: 2, unitPrice: 3500 }],
  subtotal: 7000, discount: 1200, shipping: 599, tax: null, total: 6399,
};

test('customer confirmation uses the receipt totals and keeps delivery details behind the receipt link', () => {
  const message = confirmationMessage(id, receipt, receiptUrl);
  assert.equal(message.from.address, 'hey.pawlaroid@gmail.com');
  assert.equal(message.to.address, 'customer@example.com');
  assert.match(message.subject, /2612081619-gig/);
  for (const body of [message.html, message.text]) {
    assert.match(body, /Qty 2/);
    assert.match(body, /\$63\.99/);
    assert.match(body, /\$12\.00/);
    assert.match(body, /cs_test_sample/);
    assert.doesNotMatch(body, /Private Street|3135550100/);
  }
  assert.match(message.html, /&amp;session_id=/);
});

test('confirmation sends once, retries SMTP rejection, and keeps ambiguous sends locked', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'pawlaroid-email-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const storage = filesystemOrderStorage(directory);
  let attempts = 0;
  let outcome;
  const transport = {
    async sendMail() {
      attempts++;
      if (outcome) throw outcome;
    },
  };

  const [first, second] = await Promise.all([
    sendOrderConfirmation(storage, transport, id, receipt, receiptUrl),
    sendOrderConfirmation(storage, transport, id, receipt, receiptUrl),
  ]);
  assert.ok(first || second);
  assert.equal(await sendOrderConfirmation(storage, transport, id, receipt, receiptUrl), true);
  assert.equal(attempts, 1);

  const retriedId = 'b'.repeat(64);
  outcome = { responseCode: 451, code: 'EMESSAGE', command: 'DATA' };
  await assert.rejects(sendOrderConfirmation(storage, transport, retriedId, receipt, receiptUrl), /EMESSAGE/);
  outcome = null;
  assert.equal(await sendOrderConfirmation(storage, transport, retriedId, receipt, receiptUrl), true);
  assert.equal(attempts, 3);

  const ambiguousId = 'c'.repeat(64);
  outcome = { code: 'ETIMEDOUT', command: 'DATA' };
  await assert.rejects(sendOrderConfirmation(storage, transport, ambiguousId, receipt, receiptUrl), /ETIMEDOUT/);
  outcome = null;
  assert.equal(await sendOrderConfirmation(storage, transport, ambiguousId, receipt, receiptUrl), false);
  assert.equal(attempts, 4);
});

test('fulfillment email shares the order summary and retries independently of the customer confirmation', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'pawlaroid-fulfillment-email-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const storage = filesystemOrderStorage(directory);
  const messages = [];
  const transport = {
    async sendMail(message) {
      messages.push(message);
      if (message.to.address === 'hey.pawlaroid@gmail.com' && messages.filter(entry => entry.to.address === message.to.address).length === 1) {
        throw Object.assign(new Error('Temporary rejection'), { responseCode: 451, code: 'EMESSAGE' });
      }
    },
  };
  const deliver = () => sendOrderConfirmation(storage, transport, id, receipt, receiptUrl, [], receipt.number);
  await assert.rejects(deliver, /fulfillment-notification.*EMESSAGE/);
  assert.equal(await deliver(), true);
  assert.equal(await deliver(), true);

  const customer = messages.filter(message => message.to.address === 'customer@example.com');
  const owner = messages.filter(message => message.to.address === 'hey.pawlaroid@gmail.com');
  assert.equal(customer.length, 1);
  assert.equal(owner.length, 2);
  assert.notEqual(customer[0].messageId, owner[1].messageId);
  assert.equal(owner[0].messageId, owner[1].messageId);
  assert.doesNotMatch(customer[0].html, /dashboard\.stripe\.com|manage-blobs/);
  for (const body of [owner[1].html, owner[1].text]) {
    assert.match(body, /2612081619-gig\//);
    assert.match(body, /Qty 2/);
    assert.match(body, /\$63\.99/);
    assert.match(body, /https:\/\/dashboard\.stripe\.com\/acct_1UkCbfPrpbAZw2mt\/payments/);
    assert.match(body, /manage-blobs\?directory=checkout%2Flive/);
    assert.doesNotMatch(body, /cs_test_sample|Private Street|3135550100/);
  }
});

test('archives supply an inline thumbnail for each matching design, even when another preview is missing', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'pawlaroid-confirmation-previews-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const storage = filesystemOrderStorage(directory);
  for (const [number, background] of [['01', 'red'], ['03', 'blue']]) {
    const preview = await sharp({ create: { width: 800, height: 800, channels: 3, background } }).png().toBuffer();
    await storage.writeOnce(`line-${number}-preview.png`, preview);
  }

  const items = [receipt.items[0], { ...receipt.items[0], quantity: 1 }, { ...receipt.items[0], quantity: 3 }];
  const artwork = ['01', '02', '03'].map(number => ({ preview: { path: `line-${number}-preview.png` } }));
  const messages = new Map();
  const capture = { async sendMail(options) { messages.set(options.to.address, options); } };
  assert.equal(await sendOrderConfirmation(storage, capture, id, { ...receipt, items }, receiptUrl, artwork, receipt.number), true);
  const message = messages.get('customer@example.com');
  assert.deepEqual(message.attachments.map(({ filename }) => filename), ['design-01-preview.jpg', 'design-03-preview.jpg']);
  assert.deepEqual(messages.get('hey.pawlaroid@gmail.com').attachments, message.attachments);
  const rows = [...message.html.matchAll(/<tr>(<td style="padding:12px 16px;border-bottom:[\s\S]*?<\/table><\/td>)/g)];
  assert.match(rows[0][1], /cid:tee-preview-01@pawlaroid\.co[\s\S]*Qty 2/);
  assert.doesNotMatch(rows[1][1], /cid:/);
  assert.match(rows[2][1], /cid:tee-preview-03@pawlaroid\.co[\s\S]*Qty 3/);
  const [red, blue] = await Promise.all(message.attachments.map(({ content }) => sharp(content).stats()));
  assert.ok(red.channels[0].mean > 240);
  assert.ok(blue.channels[2].mean > 240);
  const mail = await nodemailer.createTransport({ streamTransport: true, buffer: true }).sendMail(message);
  assert.match(mail.message.toString(), /Content-Type: multipart\/related/);
  assert.match(mail.message.toString(), /Content-ID: <tee-preview-03@pawlaroid\.co>/);
});
