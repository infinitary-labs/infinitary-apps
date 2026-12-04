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
  phone: {
    sentence: "Read https://example.com, see INF-12 and https://example.org.",
    links: [{ label: "https://example.com", url: "javascript:alert(1)" }],
    body: "<p>Read <span data-inf-no-link>https://example.com</span>, see INF-12 and https://example.org.</p>",
  },
};
