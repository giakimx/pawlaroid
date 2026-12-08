const minuteInDetroit = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Detroit', year: '2-digit', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

export function orderNumber(paidAt, email) {
  const parts = Object.fromEntries(minuteInDetroit.formatToParts(new Date(paidAt)).map(({ type, value }) => [type, value]));
  const letters = (email ?? '').split('@')[0].normalize('NFKD').toLowerCase().match(/[a-z]/g) ?? [];
  return parts.year + parts.month + parts.day + parts.hour + parts.minute + '-' + letters.slice(0, 3).join('').padEnd(3, 'x');
}

export function receiptCustomer(session) {
  const details = session.customer_details ?? {};
  const shipping = session.collected_information?.shipping_details ?? session.shipping_details;
  const address = shipping?.address ?? details.address ?? {};
  const names = ['first_name', 'last_name']
    .map(key => session.custom_fields?.find(field => field.key === key)?.text?.value?.trim())
    .filter(Boolean);
  return {
    name: names.join(' ') || details.individual_name || shipping?.name || details.name,
    address: [address.line1, address.line2, [address.city, [address.state, address.postal_code].filter(Boolean).join(' ')].filter(Boolean).join(', '),
      address.country === 'US' ? 'United States' : address.country].filter(Boolean).join(', '),
    email: details.email ?? session.customer_email,
    phone: details.phone,
  };
}
