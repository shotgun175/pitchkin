// The icons of the app, drawn for Pitchkin on a square of 24: lines 2 wide with round ends.

/** Writes a circle as a path. */
const circle = (x: number, y: number, r: number): string =>
  `M${x - r} ${y}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0z`;

/** Each icon as lines. */
export const ICONS = {
  groups: `${circle(12, 7.5, 3)}M6 19.5a6 6 0 0 1 12 0z${circle(4.75, 9.75, 1.75)}${circle(19.25, 9.75, 1.75)}M1.5 17.25a3.5 3.5 0 0 1 2.75-3.1M22.5 17.25a3.5 3.5 0 0 0-2.75-3.1`,
  friends: `${circle(12, 12, 9)}M9 9.75v.5M15 9.75v.5M8.25 14.25a4.5 4.5 0 0 0 7.5 0`,
  activity: `${circle(12, 12, 9)}M12 7v5l3.25 2`,
  you: `${circle(12, 7.25, 3.75)}M5 20.5a7 7 0 0 1 14 0z`,
  back: 'M15 5l-7 7 7 7',
  forward: 'M9 5l7 7-7 7',
  outside: 'M7 17L17 7M9 7h8v8',
  more: 'M12 5.5h.01M12 12h.01M12 18.5h.01',
  close: 'M6 6l12 12M18 6L6 18',
  plus: 'M12 5v14M5 12h14',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  info: `${circle(12, 12, 9)}M12 11.25v5M12 7.75h.01`,
  warning: 'M12 4L2.75 19.75h18.5zM12 10.25v3.75M12 16.9h.01',
  error: `${circle(12, 12, 9)}M12 7.5v5.25M12 16.25h.01`,
  share:
    'M12 15V3.5M8 7l4-4 4 4M7 11H6a1.5 1.5 0 0 0-1.5 1.5v7A1.5 1.5 0 0 0 6 21h12a1.5 1.5 0 0 0 1.5-1.5v-7A1.5 1.5 0 0 0 18 11h-1',
  copy: 'M10 8h9a1.5 1.5 0 0 1 1.5 1.5v10A1.5 1.5 0 0 1 19 21h-9a1.5 1.5 0 0 1-1.5-1.5v-10A1.5 1.5 0 0 1 10 8zM15.5 8V4.5A1.5 1.5 0 0 0 14 3H5a1.5 1.5 0 0 0-1.5 1.5v10A1.5 1.5 0 0 0 5 16h3.5',
  link: 'M10 14a4.5 4.5 0 0 0 6.4 0l3-3a4.5 4.5 0 0 0-6.4-6.4l-1 1M14 10a4.5 4.5 0 0 0-6.4 0l-3 3a4.5 4.5 0 0 0 6.4 6.4l1-1',
  settings: `M4 7.5h8.5M17.5 7.5H20M4 16.5h2.5M11.5 16.5H20${circle(15, 7.5, 2.5)}${circle(9, 16.5, 2.5)}`,
  waiting:
    'M7 18.5a4.5 4.5 0 0 1-.6-8.95 6 6 0 0 1 11.65 1.2A3.95 3.95 0 0 1 17.5 18.5M12 20.5v-7.25M9 16l3-3 3 3',
} as const satisfies Record<string, string>;

export type IconName = keyof typeof ICONS;

/** The same as a filled shape, for the tab that is open. What lies inside a shape is cut out of it. */
export const FILLED: Partial<Record<IconName, string>> = {
  groups: `${circle(12, 7.25, 3.75)}M5 19a7 6.5 0 0 1 14 0c0 .85-.65 1.5-1.5 1.5h-11C5.65 20.5 5 19.85 5 19z${circle(4.5, 9.5, 2.5)}${circle(19.5, 9.5, 2.5)}M4.5 13A3.9 3.9 0 0 0 .6 16.9c0 .7.45 1.1 1.1 1.1h1.75a8.6 8.6 0 0 1 2.3-4.8A3.9 3.9 0 0 0 4.5 13zM19.5 13a3.9 3.9 0 0 1 3.9 3.9c0 .7-.45 1.1-1.1 1.1h-1.75a8.6 8.6 0 0 0-2.3-4.8 3.9 3.9 0 0 1 1.25-.2z`,
  friends: `${circle(12, 12, 10)}${circle(8.75, 9.75, 1.4)}${circle(15.25, 9.75, 1.4)}M7.6 13.5h8.8a4.5 4.5 0 0 1-8.8 0z`,
  activity: `${circle(12, 12, 10)}M11 6.75a1 1 0 0 1 2 0v4.7l2.8 1.75a1 1 0 0 1-1.06 1.7l-3.27-2.05a1 1 0 0 1-.47-.85z`,
  you: `${circle(12, 7, 4.5)}M4 20a8 7 0 0 1 16 0c0 .85-.65 1.5-1.5 1.5h-13C4.65 21.5 4 20.85 4 20z`,
};
