import { test, expect, Page } from './fixtures';
import type { Response, TestInfo } from '@playwright/test';
import { LONG_TEST_TIMEOUT, LONG_OP_TIMEOUT, dismissQuickHelp, withTimeoutLabel, APP_PATH } from './helpers';

// The Circuit Browser finds the strongest synaptic paths between two neurons
// or neuron types, using VFBquery's /circuit_paths. Queries can take tens of
// seconds, so run serially to avoid loading the site.
test.describe.configure({ mode: 'serial' });

// Neuron types (classes). LC12 -> giant fiber has paths in FlyWire, BANC and
// male CNS.
const LC12 = { search: 'LC12', option: 'LC12 (lobula columnar neuron LC12)', id: 'FBbt_00100484', symbol: 'LC12' };
const GIANT_FIBER = { search: 'DNp01', option: 'DNp01 (giant fiber neuron)', id: 'FBbt_00004020', symbol: 'DNp01' };

// Single neurons (individuals). MBON21 -> LHCENT3_R is a direct 71-synapse
// connection in the hemibrain.
const MBON21 = { search: 'MBON21', option: 'FlyEM-HB:985813153', id: 'VFB_jrchk0f9' };
const LHCENT3_R = { search: 'LHCENT3', option: 'LHCENT3_R (LHCENT3_R (FlyEM-HB:487144598))', id: 'VFB_jrchjz4t' };

// A FlyWire neuron, for the same-connectome search filter.
const DNP01_FLYWIRE = { search: 'DNp01', option: 'FlyWire' };

const runButton = (page: Page) => page.locator('button:has-text("Run Query")');
const options = (page: Page) => page.locator('[role="option"]');

async function openSite(page: Page) {
  await page.goto(APP_PATH);
  await page.waitForLoadState('networkidle');
  await dismissQuickHelp(page);
}

/** Open the Circuit Browser tab and wait for its query fields. */
async function openCircuitBrowser(page: Page, testInfo?: TestInfo) {
  await page.locator('text=Circuit Browser').first().click();
  await withTimeoutLabel(
    'Circuit Browser panel to load (.neuron1 input)',
    () => page.locator('.neuron1 input').waitFor({ state: 'visible', timeout: LONG_OP_TIMEOUT }),
    testInfo,
  );
}

/** Type into a query field and wait for the search options. */
async function search(page: Page, field: '.neuron1' | '.neuron2', term: string) {
  const input = page.locator(`${field} input`);
  await input.click();
  await input.fill(term);
  await expect(options(page).first()).toBeVisible({ timeout: 30_000 });
}

/** Type into a query field and choose the first option containing `option`. */
async function choose(page: Page, field: '.neuron1' | '.neuron2', term: string, option: string) {
  await search(page, field, term);
  await options(page).filter({ hasText: option }).first().click();
  await page.waitForTimeout(500);
}

/** Set # Paths to its minimum (1) and Min Weight to `weight`. */
async function setPathsAndWeight(page: Page, weight: number) {
  const slider = page.locator('.MuiSlider-root');
  await slider.click();
  await slider.press('Home');
  const weightField = page.locator('#weightField');
  await weightField.click({ clickCount: 3 });
  await page.keyboard.type(String(weight));
  await page.keyboard.press('Tab');
  await page.waitForTimeout(300);
}

/** Click Run Query and return the /circuit_paths request's parameters. */
async function runQuery(page: Page, testInfo?: TestInfo) {
  const responsePromise = page.waitForResponse(
    r => r.url().includes('/circuit_paths?'),
    { timeout: LONG_OP_TIMEOUT },
  );
  await runButton(page).click();
  const response: Response = await withTimeoutLabel('/circuit_paths response', () => responsePromise, testInfo);
  expect(response.status()).toBe(200);
  return new URL(response.url()).searchParams;
}

type GraphData = {
  nodes: { id: string; kind: string; classLabel: string; name: string }[];
  links: { weight: number; weightLabel: string; label: string }[];
};

/**
 * Read the graph from the ForceGraph2D component's props. The
 * .force-graph-container's parent div carries the React fiber that leads to it.
 */
async function readGraphDataOnce(page: Page): Promise<GraphData | null> {
  return await page.evaluate(() => {
    const parent = document.querySelector('.force-graph-container')?.parentElement;
    if (!parent) return null;
    const fiberKey = Object.keys(parent).find(
      k => k.startsWith('__reactFiber') || k.startsWith('__reactInternalInstance'),
    );
    if (!fiberKey) return null;
    let fiber = (parent as any)[fiberKey];
    for (let i = 0; i < 30 && fiber; i++) {
      const props = fiber.memoizedProps || fiber.pendingProps;
      if (props?.data?.nodes && props?.data?.links) {
        return {
          nodes: props.data.nodes.map((n: any) => ({
            id: n.id, kind: n.kind, classLabel: n.classLabel, name: n.name,
          })),
          links: props.data.links.map((l: any) => ({
            weight: l.weight, weightLabel: l.weightLabel, label: l.label,
          })),
        };
      }
      fiber = fiber.return;
    }
    return null;
  });
}

/** Wait until the graph has nodes matching `ready`, then return it. */
async function getGraphData(
  page: Page,
  testInfo?: TestInfo,
  ready: (d: GraphData) => boolean = d => d.nodes.length > 0,
) {
  let data: GraphData | null = null;
  await withTimeoutLabel(
    'circuit graph data to populate',
    () =>
      expect(async () => {
        data = await readGraphDataOnce(page);
        expect(data).not.toBeNull();
        expect(ready(data!)).toBe(true);
      }).toPass({ timeout: LONG_OP_TIMEOUT, intervals: [500, 1000, 2000, 5000] }),
    testInfo,
  );
  return data!;
}

test.describe('VFB Circuit Browser — controls and search', () => {
  test.setTimeout(LONG_TEST_TIMEOUT);

  test.beforeEach(async ({ page }, testInfo) => {
    await openSite(page);
    await openCircuitBrowser(page, testInfo);
  });

  test('shows the query controls', async ({ page }) => {
    await expect(page.locator('.neuron1 input')).toBeVisible();
    await expect(page.locator('.neuron2 input')).toBeVisible();
    await expect(page.locator('.MuiSlider-root')).toBeVisible();
    await expect(page.locator('#weightField')).toBeVisible();
    await expect(page.locator('#reverseNeurons')).toBeVisible();
    await expect(runButton(page)).toBeVisible();
    await expect(page.locator('button:has-text("Clear")')).toBeVisible();
  });

  test('Run Query is disabled until both ends are set', async ({ page }) => {
    await expect(runButton(page)).toBeDisabled();
    await choose(page, '.neuron1', LC12.search, LC12.option);
    await expect(runButton(page)).toBeDisabled();
    await choose(page, '.neuron2', GIANT_FIBER.search, GIANT_FIBER.option);
    await expect(runButton(page)).toBeEnabled();
  });

  test('search offers neuron types tagged Class and neurons tagged Individual', async ({ page }) => {
    await search(page, '.neuron1', MBON21.search);
    await expect(options(page).filter({ hasText: 'MBON21 (mushroom body output neuron 21)' }).first()).toContainText('Class');
    await expect(options(page).filter({ hasText: MBON21.option }).first()).toContainText('Individual');
  });

  test('choosing a term fills the field and shows its tag', async ({ page }) => {
    await choose(page, '.neuron1', LC12.search, LC12.option);
    expect(await page.locator('.neuron1 input').inputValue()).toContain('LC12');
    await expect(page.locator('.circuitTermKind').filter({ hasText: 'Class' })).toBeVisible();
  });

  test('a neuron in one field limits the other to its connectome, until it is replaced by a type', async ({ page }) => {
    // From: a FlyWire neuron. To then offers only FlyWire neurons, plus types.
    await choose(page, '.neuron1', DNP01_FLYWIRE.search, DNP01_FLYWIRE.option);
    // Options update as results arrive, so poll rather than read them once.
    await search(page, '.neuron2', 'DNp01');
    await expect(async () => {
      const texts = await options(page).allInnerTexts();
      const individuals = texts.filter(t => t.includes('Individual'));
      expect(individuals.length).toBeGreaterThan(0);
      expect(individuals.filter(t => !t.includes('FlyWire'))).toEqual([]);
      expect(texts.some(t => t.includes('Class'))).toBe(true);
    }).toPass({ timeout: 30_000 });
    await page.keyboard.press('Escape');

    // From: a neuron type. To offers neurons from other connectomes again
    // (regression: the FlyWire filter used to stick).
    await choose(page, '.neuron1', LC12.search, LC12.option);
    await search(page, '.neuron2', 'DNp01');
    await expect(async () => {
      const texts = await options(page).allInnerTexts();
      expect(texts.some(t => t.includes('Individual') && !t.includes('FlyWire'))).toBe(true);
    }).toPass({ timeout: 30_000 });
  });

  test('Clear resets the fields', async ({ page }) => {
    await choose(page, '.neuron1', LC12.search, LC12.option);
    await choose(page, '.neuron2', GIANT_FIBER.search, GIANT_FIBER.option);
    await page.locator('button:has-text("Clear")').click();
    await page.waitForTimeout(500);
    expect(await page.locator('.neuron1 input').inputValue()).toBe('');
    expect(await page.locator('.neuron2 input').inputValue()).toBe('');
    await expect(runButton(page)).toBeDisabled();
  });
});

test.describe('VFB Circuit Browser — paths between neuron types (LC12 → giant fiber)', () => {
  test.setTimeout(LONG_TEST_TIMEOUT);

  let params: URLSearchParams;

  test.beforeEach(async ({ page }, testInfo) => {
    await openSite(page);
    await openCircuitBrowser(page, testInfo);
    await choose(page, '.neuron1', LC12.search, LC12.option);
    await choose(page, '.neuron2', GIANT_FIBER.search, GIANT_FIBER.option);
    params = await runQuery(page, testInfo);
  });

  test('queries /circuit_paths with the two types', async () => {
    expect(params.get('source')).toBe(LC12.id);
    expect(params.get('target')).toBe(GIANT_FIBER.id);
  });

  test('draws a path from LC12 to DNp01 with type symbols as titles', async ({ page }, testInfo) => {
    const data = await getGraphData(page, testInfo);
    const lc12 = data.nodes.find(n => n.id === LC12.id);
    const gf = data.nodes.find(n => n.id === GIANT_FIBER.id);
    expect(lc12?.kind).toBe('class');
    expect(lc12?.classLabel).toBe(LC12.symbol);
    expect(gf?.classLabel).toBe(GIANT_FIBER.symbol);
    expect(data.nodes.length).toBeGreaterThan(2);
  });

  test('links are labelled with synapses and share of input', async ({ page }, testInfo) => {
    const data = await getGraphData(page, testInfo);
    expect(data.links.length).toBeGreaterThan(0);
    for (const link of data.links) {
      expect(link.weight).toBeGreaterThan(0);
      expect(link.weightLabel).toMatch(/^\d+ · [\d.]+%$/);
      expect(link.label).toContain('Synapses:');
      expect(link.label).toContain('Connected neuron pairs:');
    }
  });

  test('legend lets you switch between connectomes', async ({ page }, testInfo) => {
    await getGraphData(page, testInfo);
    const select = page.locator('#circuitBrowserDataset');
    await expect(select).toBeVisible();
    const names = await select.locator('option').allInnerTexts();
    expect(names.some(n => n.includes('FlyWire'))).toBe(true);
    expect(names.length).toBeGreaterThan(1);

    const before = await select.inputValue();
    const other = (await select.locator('option').evaluateAll(
      (opts: HTMLOptionElement[]) => opts.map(o => o.value),
    )).find(v => v !== before)!;
    await select.selectOption(other);
    await expect(select).toHaveValue(other);
    const data = await getGraphData(page, testInfo);
    expect(data.nodes.some(n => n.id === LC12.id)).toBe(true);
  });

  test('Show example neurons draws individual neurons', async ({ page }, testInfo) => {
    await getGraphData(page, testInfo);
    const responsePromise = page.waitForResponse(
      r => r.url().includes('/circuit_paths?') && r.url().includes('instance_graph'),
      { timeout: LONG_OP_TIMEOUT },
    );
    await page.locator('#circuitBrowserShowNeurons').check();
    const response = await withTimeoutLabel('example neurons response', () => responsePromise, testInfo);
    expect(response.status()).toBe(200);
    const data = await getGraphData(page, testInfo, d => d.nodes.some(n => n.kind === 'neuron'));
    const neurons = data.nodes.filter(n => n.kind === 'neuron');
    expect(neurons.length).toBeGreaterThan(1);
    // Each neuron card is titled with its type and shows its own name.
    expect(neurons.some(n => n.classLabel === LC12.symbol)).toBe(true);
    expect(neurons.every(n => n.name && n.name.length > 0)).toBe(true);
  });
});

test.describe('VFB Circuit Browser — paths between neurons (MBON21 → LHCENT3_R)', () => {
  test.setTimeout(LONG_TEST_TIMEOUT);

  test('finds the direct 71-synapse hemibrain connection', async ({ page }, testInfo) => {
    await openSite(page);
    await openCircuitBrowser(page, testInfo);
    await choose(page, '.neuron1', MBON21.search, MBON21.option);
    await choose(page, '.neuron2', LHCENT3_R.search, LHCENT3_R.option);
    await setPathsAndWeight(page, 50);
    const params = await runQuery(page, testInfo);
    expect(params.get('source')).toBe(MBON21.id);
    expect(params.get('target')).toBe(LHCENT3_R.id);

    const data = await getGraphData(page, testInfo);
    expect(data.nodes.map(n => n.id).sort()).toEqual([LHCENT3_R.id, MBON21.id].sort());
    expect(data.nodes.every(n => n.kind === 'neuron')).toBe(true);
    expect(data.links).toHaveLength(1);
    expect(data.links[0].weight).toBe(71);
    // No example-neuron option for a search between neurons.
    await expect(page.locator('#circuitBrowserShowNeurons')).toHaveCount(0);
  });
});
