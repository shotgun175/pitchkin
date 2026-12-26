/** What SvelteKit says of the page, for the real layout and pages of the routes; a test sets the address. */
export const page = $state<{ url: { pathname: string }; state: App.PageState }>({
  url: { pathname: '/' },
  state: {},
});
