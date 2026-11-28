import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { fakeRepo, type FakeRepo } from '../../test/fakeRepo';
import RecipeLibrary from './RecipeLibrary';

const h = vi.hoisted(() => ({ repo: null as unknown as FakeRepo }));
vi.mock('../../lib/repo', () => ({ get repo() { return h.repo; } }));
vi.mock('../../auth/AuthProvider', () => ({ useAuth: () => ({ householdId: 'h1' }) }));

let opened: string[] = [];
beforeEach(() => {
  h.repo = fakeRepo();
  opened = [];
  vi.spyOn(window, 'open').mockImplementation((url) => { opened.push(String(url)); return null; });
});
afterEach(() => { vi.restoreAllMocks(); });

const asked = () => decodeURIComponent(opened[0].replace('https://claude.ai/new?q=', ''));
async function pick(option: RegExp) {
  render(<RecipeLibrary />, { wrapper: MemoryRouter });
  await userEvent.click(await screen.findByRole('button', { name: 'Add a recipe' }));
  await userEvent.click(within(screen.getByRole('group', { name: 'Add a recipe' })).getByRole('button', { name: option }));
  return screen.getByRole('form');
}

test('Add a recipe offers four ways, and a quick snack', async () => {
  render(<RecipeLibrary />, { wrapper: MemoryRouter });
  await userEvent.click(await screen.findByRole('button', { name: 'Add a recipe' }));
  const panel = screen.getByRole('group', { name: 'Add a recipe' });
  for (const name of [/Create with Claude/, /From a YouTube video/, /From a website/, /From Cookidoo/, /Quick snack/]) {
    expect(within(panel).getByRole('button', { name })).toBeInTheDocument();
  }
});

test('from a website: the link and a note open the Claude app with both typed in', async () => {
  const form = await pick(/From a website/);
  await userEvent.type(within(form).getByRole('textbox', { name: 'Recipe link' }), ' https://www.bbcgoodfood.com/recipes/curry ');
  await userEvent.type(within(form).getByRole('textbox', { name: /Anything to change/ }), 'No mushrooms');
  await userEvent.click(within(form).getByRole('button', { name: 'Add with Claude' }));
  expect(asked()).toBe('Add this recipe to the Family Food Planner: https://www.bbcgoodfood.com/recipes/curry. No mushrooms');
  expect(screen.queryByRole('form')).not.toBeInTheDocument();
});

test('from a website: something that is not a link opens nothing', async () => {
  const form = await pick(/From a website/);
  await userEvent.type(within(form).getByRole('textbox', { name: 'Recipe link' }), 'katsu curry');
  await userEvent.click(within(form).getByRole('button', { name: 'Add with Claude' }));
  expect(screen.getByRole('alert')).toHaveTextContent(/Paste a link/);
  expect(opened).toEqual([]);
});

test('from a YouTube video: the link, which part and a note', async () => {
  const form = await pick(/From a YouTube video/);
  await userEvent.type(within(form).getByRole('textbox', { name: 'Video link' }), 'https://youtu.be/abcDEF12345');
  await userEvent.type(within(form).getByRole('textbox', { name: /Which part/ }), 'the curry, from 1:12:00');
  await userEvent.type(within(form).getByRole('textbox', { name: /Anything to change/ }), 'Milder');
  await userEvent.click(within(form).getByRole('button', { name: 'Add with Claude' }));
  expect(asked()).toBe('Add this recipe to the Family Food Planner: https://youtu.be/abcDEF12345 (the curry, from 1:12:00). Milder');
});

test('from a YouTube video: a link that is not YouTube opens nothing', async () => {
  const form = await pick(/From a YouTube video/);
  await userEvent.type(within(form).getByRole('textbox', { name: 'Video link' }), 'https://www.bbcgoodfood.com/recipes/curry');
  await userEvent.click(within(form).getByRole('button', { name: 'Add with Claude' }));
  expect(screen.getByRole('alert')).toHaveTextContent(/YouTube/);
  expect(opened).toEqual([]);
});

test('create with Claude: what you want opens the Claude app to write a new recipe', async () => {
  const form = await pick(/Create with Claude/);
  await userEvent.type(within(form).getByRole('textbox', { name: /What would you like/ }), 'A quick salmon traybake the little one will eat');
  await userEvent.click(within(form).getByRole('button', { name: 'Create with Claude' }));
  expect(asked()).toBe('Create a new recipe for the Family Food Planner: A quick salmon traybake the little one will eat');
});

test('from Cookidoo: the link and the pasted recipe go to the Claude app', async () => {
  const form = await pick(/From Cookidoo/);
  await userEvent.type(within(form).getByRole('textbox', { name: 'Cookidoo link' }), 'https://cookidoo.co.uk/recipes/recipe/en-GB/r59322');
  await userEvent.type(within(form).getByRole('textbox', { name: /The recipe, pasted/ }), 'Chicken korma. Ingredients: 500g chicken. Preparation: 1. Chop 5 sec/speed 5.');
  await userEvent.click(within(form).getByRole('button', { name: 'Add with Claude' }));
  // Kept as Cookidoo has it, unless you choose to rewrite it.
  expect(within(form).getByRole('radio', { name: /Keep it as Cookidoo has it/ })).toBeChecked();
  expect(asked()).toBe('Add this Cookidoo recipe to the Family Food Planner (source_url https://cookidoo.co.uk/recipes/recipe/en-GB/r59322). Keep it exactly as Cookidoo has it: the same ingredients, amounts, steps and Thermomix settings, only put into the app\'s format. Here it is, pasted from Cookidoo:\n\nChicken korma. Ingredients: 500g chicken. Preparation: 1. Chop 5 sec/speed 5.');
});

test('from Cookidoo: it can be rewritten for our kit instead', async () => {
  const form = await pick(/From Cookidoo/);
  await userEvent.type(within(form).getByRole('textbox', { name: 'Cookidoo link' }), 'https://cookidoo.co.uk/recipes/recipe/en-GB/r59322');
  await userEvent.type(within(form).getByRole('textbox', { name: /The recipe, pasted/ }), 'Chicken korma.');
  await userEvent.click(within(form).getByRole('radio', { name: /Rewrite it for our kit/ }));
  await userEvent.click(within(form).getByRole('button', { name: 'Add with Claude' }));
  expect(asked()).toBe('Add this Cookidoo recipe to the Family Food Planner (source_url https://cookidoo.co.uk/recipes/recipe/en-GB/r59322). Rewrite it for our household and kit, as for any other recipe. Here it is, pasted from Cookidoo:\n\nChicken korma.');
});

test('from Cookidoo: it needs a Cookidoo link and the recipe pasted in', async () => {
  const form = await pick(/From Cookidoo/);
  await userEvent.type(within(form).getByRole('textbox', { name: 'Cookidoo link' }), 'https://example.com/r1');
  await userEvent.click(within(form).getByRole('button', { name: 'Add with Claude' }));
  expect(screen.getByRole('alert')).toHaveTextContent(/Cookidoo link/);
  await userEvent.clear(within(form).getByRole('textbox', { name: 'Cookidoo link' }));
  await userEvent.type(within(form).getByRole('textbox', { name: 'Cookidoo link' }), 'https://cookidoo.co.uk/created-recipes/en-GB/abc');
  await userEvent.click(within(form).getByRole('button', { name: 'Add with Claude' }));
  expect(screen.getByRole('alert')).toHaveTextContent(/Paste the recipe/);
  expect(opened).toEqual([]);
});

describe('with no signal', () => {
  const setOnline = (v: boolean) => Object.defineProperty(window.navigator, 'onLine', { value: v, configurable: true });
  afterEach(() => { setOnline(true); localStorage.clear(); });

  test('a recipe added offline is kept in Recipes to add, and nothing opens', async () => {
    setOnline(false);
    const form = await pick(/From a website/);
    await userEvent.type(within(form).getByLabelText('Recipe link'), 'https://www.bbcgoodfood.com/recipes/chicken-traybake');
    await userEvent.click(within(form).getByRole('button', { name: /Claude|Add/ }));
    expect(opened).toEqual([]);
    expect(screen.getByRole('status')).toHaveTextContent("Saved. It goes to Claude once you've got signal.");
    const toAdd = screen.getByRole('region', { name: 'Recipes to add' });
    expect(toAdd).toHaveTextContent('bbcgoodfood.com/recipes/chicken-traybake');
    expect(within(toAdd).getByRole('button', { name: /Send to Claude/ })).toBeDisabled();
  });

  test('back online, one tap sends it to Claude as usual and takes it off the list', async () => {
    setOnline(false);
    const form = await pick(/From a website/);
    await userEvent.type(within(form).getByLabelText('Recipe link'), 'https://www.bbcgoodfood.com/recipes/chicken-traybake');
    await userEvent.click(within(form).getByRole('button', { name: /Claude|Add/ }));
    setOnline(true);
    window.dispatchEvent(new Event('online'));
    const toAdd = await screen.findByRole('region', { name: 'Recipes to add' });
    await userEvent.click(within(toAdd).getByRole('button', { name: /Send to Claude/ }));
    expect(asked()).toContain('Add this recipe to the Family Food Planner: https://www.bbcgoodfood.com/recipes/chicken-traybake');
    expect(screen.queryByRole('region', { name: 'Recipes to add' })).not.toBeInTheDocument();
  });

  test('one can be removed without sending it', async () => {
    setOnline(false);
    const form = await pick(/Create with Claude/);
    await userEvent.type(within(form).getByRole('textbox'), 'a quick salmon traybake');
    await userEvent.click(within(form).getByRole('button', { name: /Claude|Add/ }));
    await userEvent.click(within(screen.getByRole('region', { name: 'Recipes to add' })).getByRole('button', { name: /Remove/ }));
    expect(screen.queryByRole('region', { name: 'Recipes to add' })).not.toBeInTheDocument();
  });
});
