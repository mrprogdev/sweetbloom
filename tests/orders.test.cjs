const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function loadPage(filename, orders = []) {
  const html = fs.readFileSync(path.join(__dirname, '..', filename), 'utf8');
  const listeners = {};
  const area = { value: '', required: false, disabled: true };
  const field = { hidden: true };
  const fulfilment = { value: 'Self-collection', addEventListener: () => {} };
  const form = {
    elements: { deliveryArea: area, fulfilment },
    addEventListener: (event, handler) => { listeners[event] = handler; },
    reset: () => { listeners.reset(); area.value = ''; fulfilment.value = 'Self-collection'; },
  };
  let receipt = '', stored, writes = 0, rows = [];
  const context = vm.createContext({
    db: { orders: structuredClone(orders) },
    localStorage: { setItem: (key, value) => { stored = JSON.parse(value); writes++; } },
    $: selector => selector === '#orderForm' ? form : selector === '#deliveryAreaField' ? field : fulfilment,
    $$: () => rows,
    document: { querySelector: () => ({ src: html.match(/<img class="brand-logo" src="([^"]+)"/)[1] }) },
    window: { open: () => ({ document: { write: value => { receipt = value; }, close: () => {} } }) },
    FormData: class { constructor(target) { this.values = target.values; } get(key) { return this.values[key] ?? ''; } },
    alert: message => { throw Error(message); },
    save: () => {}, closeModal: () => {},
  });
  vm.runInContext(html.slice(html.indexOf('function money('), html.indexOf('function showPage(')), context);
  vm.runInContext(html.slice(html.indexOf('function exportReceipt('), html.indexOf('function removeItem(')), context);
  const submit = html.split('\n').find(line => line.startsWith("$('#orderForm').addEventListener('submit'"));
  vm.runInContext(submit, context);
  return {
    context, form, area, field, html,
    get stored() { return stored; }, get writes() { return writes; },
    receipt(order) { context.db.orders = [order]; context.exportReceipt(0); return receipt; },
    submit(values, items) {
      rows = items.map(item => ({ querySelector: selector => ({ value: item[{
        '.item-size': 'size', '.item-type': 'type', '.item-flavour': 'flavour', '.item-qty': 'qty',
      }[selector]] }) }));
      listeners.submit({ preventDefault() {}, target: { values, reset: form.reset } });
      return context.db.orders.at(-1);
    },
  };
}

for (const filename of ['index.html', 'sweetbloom_web_page.html']) {
  test(`${filename}: all product categories and mixed totals`, () => {
    const { context: c } = loadPage(filename);
    for (const [size, type, qty] of [['Standard', 'Basic', 3], ['Standard', 'Premium', 2], ['Baby', 'Basic', 5], ['Baby', 'Premium', 4]]) {
      assert.equal(c.itemAmount({ size, type, qty }), 1);
    }
    assert.equal(c.totalFor(3, 2, 5, 4, 2), 6);
  });

  test(`${filename}: actual order submission adds each delivery fee once`, () => {
    for (const [area, expected] of [['KB', 5], ['Tutong', 7], ['Bandar', 12], ['', 2]]) {
      const page = loadPage(filename);
      const order = page.submit({ fulfilment: area ? 'Delivery' : 'Self-collection', deliveryArea: area || 'Bandar', other: 0 }, [
        { size: 'Baby', type: 'Basic', flavour: 'Chocolate', qty: 5 },
        { size: 'Baby', type: 'Premium', flavour: 'Biscoff', qty: 4 },
      ]);
      assert.equal(order.total, expected);
      assert.equal(order.deliveryArea, area);
      assert.equal(order.deliveryFee, expected - 2);
      assert.equal(order.babyBasic, 5);
      assert.equal(order.babyPremium, 4);
      const receipt = page.receipt(order);
      assert.match(receipt, new RegExp(`Total due</span><span>BND \\$${expected.toFixed(2)}`));
      assert.equal((receipt.match(/<td>Delivery fee/g) || []).length, area ? 1 : 0);
    }
  });

  test(`${filename}: delivery selection validation, switching and reset`, () => {
    const page = loadPage(filename);
    assert.throws(() => page.submit({ fulfilment: 'Delivery' }, [{ size: 'Baby', type: 'Premium', flavour: 'Biscoff', qty: 4 }]), /choose the delivery area/);
    assert.equal(page.context.db.orders.length, 0);
    page.form.elements.fulfilment.value = 'Delivery';
    page.context.syncDeliveryFields();
    assert.equal(page.field.hidden, false);
    assert.equal(page.area.required, true);
    assert.equal(page.area.disabled, false);
    page.area.value = 'Bandar';
    page.form.elements.fulfilment.value = 'Self-collection';
    page.context.syncDeliveryFields();
    assert.equal(page.area.value, '');
    assert.equal(page.field.hidden, true);
    page.form.elements.fulfilment.value = 'Delivery';
    page.context.syncDeliveryFields();
    page.form.reset();
    assert.equal(page.field.hidden, true);
    assert.equal(page.area.required, false);
    assert.equal(page.area.disabled, true);
    assert.match(page.html, /\.field\[hidden\]\{display:none\}/);
  });

  test(`${filename}: legacy delivery, additional charges and explicit zero`, () => {
    const page = loadPage(filename);
    const legacy = { fulfilment: 'Delivery', basic: 6, other: 10 };
    assert.equal(page.context.orderTotal(legacy), 12);
    let receipt = page.receipt(legacy);
    assert.match(receipt, /Delivery fee<\/td><td>—<\/td><td>BND \$10\.00/);
    assert.doesNotMatch(receipt, /Other \/ additional items/);
    const modern = { ...legacy, deliveryArea: 'KB', deliveryFee: 3, other: 2 };
    assert.equal(page.context.orderTotal(modern), 7);
    receipt = page.receipt(modern);
    assert.match(receipt, /Delivery fee – KB/);
    assert.match(receipt, /Other \/ additional items/);
    assert.equal(page.context.orderTotal({ ...modern, deliveryFee: 0 }), 4);
    assert.doesNotMatch(page.receipt({ ...modern, deliveryFee: 0 }), /<td>Delivery fee/);
    assert.equal(page.context.orderTotal({ ...modern, fulfilment: 'Self-collection' }), 4);
  });

  test(`${filename}: migration corrects identifiable history and survives reload`, () => {
    const page = loadPage(filename, [
      { fulfilment: 'Delivery', other: 10, baby: 4, total: 10.8, items: [{ size: 'Baby', type: 'Premium', qty: 4, piecesPerDollar: 5 }] },
      { babyBasic: 5, babyPremium: 4, total: 1.8 },
      { baby: 4, total: 0.8 },
      { total: 25 },
    ]);
    page.context.repriceOrders();
    const orders = page.context.db.orders;
    assert.equal(orders[0].total, 11);
    assert.equal(orders[0].items[0].piecesPerDollar, 4);
    assert.equal(orders[0].babyPremium, 4);
    assert.equal(orders[1].total, 2);
    assert.equal(orders[2].total, 0.8);
    assert.equal(orders[3].total, 25);
    assert.equal(page.writes, 1);
    page.context.repriceOrders();
    assert.equal(page.writes, 1);
    const reloaded = loadPage(filename, page.stored.orders);
    reloaded.context.repriceOrders();
    assert.equal(reloaded.writes, 0);
    const aggregateOrder = reloaded.context.db.orders[1];
    assert.match(reloaded.receipt(reloaded.context.db.orders[0]), /BND \$1\.00/);
    const aggregateReceipt = reloaded.receipt(aggregateOrder);
    assert.equal((aggregateReceipt.match(/<td>BND \$1\.00<\/td>/g) || []).length, 2);
  });

  test(`${filename}: receipt reuses the embedded logo and escapes area text`, () => {
    const page = loadPage(filename);
    const receipt = page.receipt({ basic: 3, fulfilment: 'Delivery', deliveryFee: 3, deliveryArea: '<KB>' });
    const source = page.html.match(/<img class="brand-logo" src="([^"]+)"/)[1];
    assert.ok(source.startsWith('data:image/'));
    assert.ok(receipt.includes(`src="${source}"`));
    assert.match(receipt, /Delivery fee – &lt;KB&gt;/);
    assert.match(receipt, /id="invoiceCard"/);
  });
}

test('both standalone pages remain identical', () => {
  assert.deepEqual(fs.readFileSync(path.join(__dirname, '..', 'index.html')), fs.readFileSync(path.join(__dirname, '..', 'sweetbloom_web_page.html')));
});
