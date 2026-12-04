// The closing-note plan keeps rejected labels plain without changing unrelated navigation.
export const closingNoteFrameCases = {
  unsafe: {
    sentence: "Read https://example.com and see INF-12 and c-abcdef.",
    links: [{ label: "https://example.com", url: "javascript:alert(1)" }],
    body: "<p>Read <span data-inf-no-link>https://example.com</span> and see INF-12 and c-abcdef.</p>",
  },
  ordinary: {
    sentence: "See INF-12, c-abcdef and https://example.org.",
    links: [],
    body: "<p>See INF-12, c-abcdef and https://example.org.</p>",
  },
  rejectedKey: {
    sentence: "See INF-13 and INF-12.",
    links: [{ label: "INF-13", url: "javascript:alert(1)" }],
    body: "<p>See <span data-inf-no-link>INF-13</span> and INF-12.</p>",
  },
  partialAddress: {
    sentence: "Read https://example.org/docs and https://example.com.",
    links: [{ label: "docs", url: "javascript:alert(1)" }],
    body: "<p>Read <span data-inf-no-link>https://example.org/docs</span> and https://example.com.</p>",
  },
  prefixedAddress: {
    sentence: "Read xhttps://example.org/docs and https://example.com.",
    links: [{ label: "docs", url: "javascript:alert(1)" }],
    body: "<p>Read <span data-inf-no-link>xhttps://example.org/docs</span> and https://example.com.</p>",
  },
  partialEntry: {
    sentence: "See c-abcdef-other and c-abcdef.",
    links: [{ label: "-other", url: "javascript:alert(1)" }],
    body: "<p>See <span data-inf-no-link>c-abcdef-other</span> and c-abcdef.</p>",
  },
  partialKey: {
    sentence: "See INF-123-456 and INF-12.",
    links: [{ label: "-456", url: "javascript:alert(1)" }],
    body: "<p>See <span data-inf-no-link>INF-123-456</span> and INF-12.</p>",
  },
  linkedAddress: {
    sentence: "Read https://example.org/docs/guide and https://example.com.",
    links: [{ label: "docs", url: "https://example.com/docs" }],
    body: '<p>Read <span data-inf-no-link>https://example.org/</span><a class="inf-mono" href="https://example.com/docs">docs</a><span data-inf-no-link>/guide</span> and https://example.com.</p>',
  },
  composedRejected: {
    sentence: "Read note-https://example.org/https://example.com and https://example.net.",
    links: [{ label: "note-", url: "javascript:alert(1)" }],
    body: "<p>Read <span data-inf-no-link>note-https://example.org/https://example.com</span> and https://example.net.</p>",
  },
  composedAuthored: {
    sentence: "Read note-https://example.org/https://example.com and https://example.net.",
    links: [{ label: "note-", url: "https://example.com/note" }],
    body: '<p>Read <a class="inf-mono" href="https://example.com/note">note-</a><span data-inf-no-link>https://example.org/https://example.com</span> and https://example.net.</p>',
  },
  phone: {
    sentence: "Read https://example.com, see INF-12 and https://example.org.",
    links: [{ label: "https://example.com", url: "javascript:alert(1)" }],
    body: "<p>Read <span data-inf-no-link>https://example.com</span>, see INF-12 and https://example.org.</p>",
  },
};
