import type { Component } from 'svelte';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';
import Banner from '../../../src/lib/ui/Banner.svelte';
import Busy from '../../../src/lib/ui/Busy.svelte';
import Button from '../../../src/lib/ui/Button.svelte';
import Card from '../../../src/lib/ui/Card.svelte';
import Choice from '../../../src/lib/ui/Choice.svelte';
import Empty from '../../../src/lib/ui/Empty.svelte';
import Field from '../../../src/lib/ui/Field.svelte';
import Row from '../../../src/lib/ui/Row.svelte';
import Tile from '../../../src/lib/ui/Tile.svelte';
import Toggle from '../../../src/lib/ui/Toggle.svelte';
import ScreenHost from '../fixtures/ScreenHost.svelte';
import { axeProblems, expectNoAxe } from './axe.ts';
import {
  expectNoOverflow,
  html,
  resetPage,
  smallTargets,
  THEMES,
  useTheme,
  words,
} from './look.ts';

const nothing = (): void => {};
/** Makes one entry of the table; the props are checked against the component here. */
const state = <P extends Record<string, unknown>>(
  what: string,
  component: Component<P, Record<string, never>, string>,
  props: P,
): [string, Component<Record<string, unknown>>, Record<string, unknown>] => [
  what,
  component as unknown as Component<Record<string, unknown>>,
  props,
];
const secret = { showLabel: 'Show', hideLabel: 'Hide' };
const KINDS = ['main', 'quiet', 'spark', 'danger'] as const;
const TONES = ['info', 'warn', 'danger'] as const;

const STATES = [
  ...KINDS.flatMap((kind) => [
    state(`Button ${kind}`, Button, { kind, children: words('Save') }),
    state(`Button ${kind}, busy`, Button, { kind, busy: true, children: words('Save') }),
    state(`Button ${kind}, disabled`, Button, { kind, disabled: true, children: words('Save') }),
  ]),
  state('Button as a link', Button, { href: '/new', children: words('New group') }),
  state('Button as a busy link', Button, { href: '/new', busy: true, children: words('New') }),
  state('Button as a disabled link', Button, {
    href: '/new',
    disabled: true,
    children: words('New'),
  }),
  state('Button with one letter', Button, { children: words('A') }),
  state('Field', Field, { label: 'Your name', value: '' }),
  state('Field with a hint', Field, { label: 'Your name', value: 'Ana', hint: 'As they know you' }),
  state('Field with an error', Field, {
    label: 'Email',
    kind: 'email',
    value: 'ana@',
    hint: 'Only you see it',
    error: 'This is not an email address',
  }),
  state('Field with a password', Field, {
    label: 'Password',
    kind: 'password',
    value: 'a',
    ...secret,
  }),
  state('Field with a new password', Field, {
    label: 'Password',
    kind: 'new-password',
    value: '',
    error: 'Too short',
    ...secret,
  }),
  state('Field with a code', Field, { label: 'Recovery code', kind: 'code', value: 'K7QM' }),
  state('Toggle, off', Toggle, { label: 'Notices', checked: false }),
  state('Toggle, on', Toggle, { label: 'Notices', checked: true, hint: 'On this phone' }),
  state('Card', Card, { title: 'People', children: html('<p>Ana</p>') }),
  state('Toggle, busy', Toggle, { label: 'Notices', checked: true, busy: true, hint: 'Here' }),
  state('Choice', Choice as unknown as Component<Record<string, unknown>>, {
    ...{ label: 'Look', value: 'light', onchoose: nothing },
    options: [
      { value: 'system', label: 'Same as the phone' },
      { value: 'light', label: 'Light' },
    ],
  }),
  state('Row that leads out', Row, { href: '/a.txt', isOutside: true, children: words('Ana') }),
  state('Row as a link', Row, { href: '/g/a', children: words('Ana'), trailing: words('Admin') }),
  state('Row as a button', Row, { onclick: nothing, children: words('Ana') }),
  state('Row, busy', Row, { onclick: nothing, busy: true, children: words('Ana') }),
  state('Row as a busy link', Row, { href: '/g/a', busy: true, children: words('Ana') }),
  state('Row', Row, { leading: words('A'), children: words('Ana') }),
  ...TONES.flatMap((tone) => [
    state(`Banner ${tone}`, Banner, { tone, children: words('3 changes wait') }),
    state(`Banner ${tone}, with all it can have`, Banner, {
      tone,
      children: words('3 changes wait'),
      ondismiss: nothing,
      dismissLabel: 'Dismiss',
      action: { label: 'Send now', run: nothing },
    }),
  ]),
  state('Empty', Empty, {
    icon: 'groups',
    title: 'No groups yet',
    children: html('<p>Make one.</p>'),
    action: html('<p>Or join one.</p>'),
  }),
  state('Busy', Busy, { label: 'Loading' }),
  state('Tile', Tile, { seed: 'a', name: 'Book club' }),
  state('Screen with the tabs', ScreenHost, {}),
];

afterEach(resetPage);

describe.each(THEMES)('in the %s theme', (theme) => {
  beforeEach(() => {
    useTheme(theme);
  });

  it.each(STATES)('%s can be used by everybody', async (_, component, props) => {
    const { container } = await render(component, props);
    expect(container.children.length).toBeGreaterThan(0);
    // axe passes over what a screen reader is not told yet.
    const untold = ':is([role="status"], [role="alert"]) > [aria-hidden]';
    await expect.poll(() => container.querySelector(untold)).toBeNull();
    await expectNoAxe(container);
    expect(smallTargets(container)).toEqual([]);
    expectNoOverflow(container);
  });
});

it('finds what is wrong, by its rule and its place', async () => {
  const wrong = document.createElement('div');
  wrong.innerHTML = `
    <button id="bare"></button>
    <p id="pale" style="color:#aaa;background:#fff">Pale</p>
    <a id="one" href="/a" style="display:inline-block;width:9px;height:9px;overflow:hidden">a</a>
    <a id="two" href="/b" style="display:inline-block;width:9px;height:9px;overflow:hidden">b</a>`;
  document.body.append(wrong);
  const found = await axeProblems(wrong);
  expect(found).toContain('button-name: #bare');
  expect(found).toContain('color-contrast: #pale');
  expect(found.some((one) => one.startsWith('target-size: '))).toBe(true);
  expect(smallTargets(wrong)).toHaveLength(3);
  wrong.remove();
});
