const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function calculator(filename) {
  const html = fs.readFileSync(path.join(__dirname, '..', filename), 'utf8');
  const keys = ['standard-basic', 'standard-premium', 'baby-basic', 'baby-premium'];
  const nodes = {};
  const field = value => ({ value: String(value), textContent: '' });
  const row = fields => ({ fields, querySelector: selector => fields[selector] });
  const ingredients = [row({ '.cost-supply': field(0), '.cost-qty': field(1000), '.cost-line-cost': field('') })];
  const production = [], sales = [];
  keys.forEach((key, i) => {
    production[i] = row({ '.prod-qty': field([30, 20, 40, 10][i]), '.prod-pack': field(i + 1), '.prod-pack-cost': field('') });
    sales[i] = row(Object.fromEntries(['.sold-qty', '.sales-produced', '.sales-remaining', '.sales-amount', '.sales-unit-cost'].map(s => [s, field(0)])));
    nodes[`#productionRows tr[data-product="${key}"]`] = production[i];
    nodes[`#salesRows tr[data-product="${key}"]`] = sales[i];
  });
  const context = vm.createContext({
    db: { supplies: [
      { category: 'Ingredient', qty: 1000, cost: 10, unit: 'g' },
      ...[1, 2, 3, 4].map(cost => ({ category: 'Packaging', qty: 100, cost, unit: 'pcs' })),
    ] },
    $: selector => nodes[selector] ||= field(''),
    $$: () => ingredients,
    money: n => 'BND $' + Number(n || 0).toFixed(2),
  });
  vm.runInContext(html.slice(html.indexOf('const calcProducts='), html.indexOf('function exportData(){')), context);
  return { context, production, sales, nodes, ingredients, calculate: () => context.calculate() };
}

for (const filename of ['index.html', 'sweetbloom_web_page.html']) {
  test(`${filename}: mixed batch allocates ingredient cost by weight and packaging by category`, () => {
    const c = calculator(filename);
    [15, 10, 20, 5].forEach((qty, i) => { c.sales[i].fields['.sold-qty'].value = String(qty); });
    c.calculate();
    assert.equal(c.nodes['#ingredientCostDisplay'].textContent, 'BND $10.00');
    assert.equal(c.nodes['#packagingCostDisplay'].textContent, 'BND $2.30');
    assert.equal(c.nodes['#batchCostDisplay'].textContent, 'BND $12.30');
    assert.equal(c.nodes['#yieldDisplay'].textContent, '100');
    assert.equal(c.nodes['#calcSales'].textContent, 'BND $15.25');
    assert.equal(c.nodes['#costSoldDisplay'].textContent, 'BND $6.15');
    assert.equal(c.nodes['#unsoldCostDisplay'].textContent, 'BND $6.15');
    assert.equal(c.nodes['#calcProfit'].textContent, 'BND $9.10');
    assert.equal(c.sales[0].fields['.sales-unit-cost'].textContent, 'BND $0.14');
    assert.equal(c.sales[1].fields['.sales-unit-cost'].textContent, 'BND $0.19');
    assert.equal(c.sales[2].fields['.sales-unit-cost'].textContent, 'BND $0.08');
    assert.equal(c.sales[3].fields['.sales-unit-cost'].textContent, 'BND $0.09');
    assert.equal(c.sales[2].fields['.sales-remaining'].textContent, '20');
    c.ingredients[0].fields['.cost-qty'].value = '2000';
    const input = c.sales[0].fields['.sold-qty'];
    c.calculate();
    assert.equal(c.sales[0].fields['.sold-qty'], input);
    assert.equal(input.value, '15');
    assert.equal(c.nodes['#calcSales'].textContent, 'BND $15.25');
    assert.equal(c.nodes['#costSoldDisplay'].textContent, 'BND $11.15');
  });

  test(`${filename}: unsold and fully sold batches reconcile with batch cost`, () => {
    const c = calculator(filename);
    c.calculate();
    assert.equal(c.nodes['#unsoldCostDisplay'].textContent, 'BND $12.30');
    assert.equal(c.nodes['#calcProfit'].textContent, 'BND $0.00');
    c.sales.forEach((row, i) => { row.fields['.sold-qty'].value = c.production[i].fields['.prod-qty'].value; });
    c.calculate();
    assert.equal(c.nodes['#costSoldDisplay'].textContent, 'BND $12.30');
    assert.equal(c.nodes['#unsoldCostDisplay'].textContent, 'BND $0.00');
    assert.equal(c.nodes['#calcSales'].textContent, 'BND $30.50');
    assert.equal(c.nodes['#calcProfit'].textContent, 'BND $18.20');
  });

  test(`${filename}: sold quantities stay within production after edits`, () => {
    const c = calculator(filename);
    c.sales[0].fields['.sold-qty'].value = '99';
    c.sales[1].fields['.sold-qty'].value = '-5';
    c.sales[2].fields['.sold-qty'].value = '3.8';
    c.calculate();
    assert.equal(c.sales[0].fields['.sold-qty'].value, '30');
    assert.equal(c.sales[1].fields['.sold-qty'].value, '0');
    assert.equal(c.sales[2].fields['.sold-qty'].value, '3');
    c.production[0].fields['.prod-qty'].value = '5';
    c.calculate();
    assert.equal(c.sales[0].fields['.sold-qty'].value, '5');
    assert.equal(c.sales[0].fields['.sold-qty'].max, '5');
    assert.equal(c.sales[0].fields['.sales-remaining'].textContent, '0');
  });

  test(`${filename}: zero production and missing packaging produce finite estimates`, () => {
    const c = calculator(filename);
    c.production.forEach(row => { row.fields['.prod-qty'].value = '0'; });
    c.calculate();
    assert.equal(c.nodes['#batchCostDisplay'].textContent, 'BND $10.00');
    assert.equal(c.nodes['#costSoldDisplay'].textContent, 'BND $0.00');
    assert.match(c.nodes['#calcHint'].textContent, /Enter the number of tubes/);
    c.production[0].fields['.prod-qty'].value = '10';
    c.production[0].fields['.prod-pack'].value = '';
    c.calculate();
    assert.equal(c.nodes['#unsoldCostDisplay'].textContent, 'BND $10.00');
    assert.match(c.nodes['#calcHint'].textContent, /Choose packaging/);
  });
}
