// Keep a bound on image buffers and network requests while processing separate designs.
export async function mapCheckoutLines(items, work) {
  const output = [];
  for (let index = 0; index < items.length; index += 2) {
    const results = await Promise.allSettled(items.slice(index, index + 2).map((item, offset) => work(item, index + offset)));
    const failure = results.find(result => result.status === 'rejected');
    if (failure) throw failure.reason;
    output.push(...results.map(result => result.value));
  }
  return output;
}
