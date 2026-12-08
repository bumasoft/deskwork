// The documentation site is generated from the same Markdown a reader finds on GitHub.
//
// There is no second copy of the docs: `npm run site:build` renders the files in `docs/` and the few
// top-level sheets that belong to a reader (CONTRIBUTING, SECURITY, …), adding only the layout, the
// navigation and a landing page that this directory owns. New prose goes in the Markdown, always.

export const site = {
  name: "DeskWork",
  tagline: "A desk for one person and an assistant.",
  description:
    "DeskWork is a local-first desk for one person and an assistant. Put a spec, a note, a screenshot or a folder on the desk, summon the assistant, and read the memo it leaves. Free and open source, MIT, bring your own model key.",
  origin: "https://bumasoft.github.io/deskwork/",
  repo: "https://github.com/bumasoft/deskwork",
  licence: "MIT",
  version: "0.1.0",
  buildNote: "Generated from the Markdown in the repository.",
};

// One page = one file in the repo. `out` is the directory written under site/dist/.
// `nav` is the label in the sidebar; the page's own H1 stays the H1.
export const pages = {
  overview: {
    source: "site/content/home.html",
    out: "",
    home: true,
    nav: "Overview",
    title: "DeskWork — a desk for one person and an assistant",
    description: site.description,
  },
  quickstart: {
    source: "docs/getting-started.md",
    out: "getting-started",
    nav: "Quickstart",
    section: "Get started",
  },
  installing: {
    source: "docs/installing.md",
    out: "installing",
    nav: "Installing",
    section: "Get started",
  },
  using: {
    source: "docs/using-deskwork.md",
    out: "using",
    nav: "The desk",
    section: "Using DeskWork",
  },
  marginalia: {
    source: "docs/marginalia.md",
    out: "marginalia",
    nav: "Marginalia",
    section: "Using DeskWork",
  },
  keyboard: {
    source: "docs/keyboard.md",
    out: "keyboard",
    nav: "Keyboard & shortcuts",
    section: "Using DeskWork",
  },
  privacy: {
    source: "docs/privacy.md",
    out: "privacy",
    nav: "Your data",
    section: "Using DeskWork",
  },
  architecture: {
    source: "docs/architecture.md",
    out: "architecture",
    nav: "Architecture",
    section: "Reference",
  },
  "data-model": {
    source: "docs/data-model.md",
    out: "data-model",
    nav: "Data model",
    section: "Reference",
  },
  api: {
    source: "docs/api.md",
    out: "api",
    nav: "HTTP API",
    section: "Reference",
  },
  probes: {
    source: "docs/probes.md",
    out: "probes",
    nav: "Testing & probes",
    section: "Reference",
  },
  troubleshooting: {
    source: "docs/troubleshooting.md",
    out: "troubleshooting",
    nav: "Troubleshooting",
    section: "Help",
  },
  support: {
    source: "SUPPORT.md",
    out: "support",
    nav: "Support",
    section: "Help",
  },
  contributing: {
    source: "CONTRIBUTING.md",
    out: "contributing",
    nav: "Contributing",
    section: "Project",
  },
  security: {
    source: "SECURITY.md",
    out: "security",
    nav: "Security",
    section: "Project",
  },
  releasing: {
    source: "docs/release.md",
    out: "releasing",
    nav: "Releasing",
    section: "Project",
  },
  roadmap: {
    source: "ROADMAP.md",
    out: "roadmap",
    nav: "Roadmap",
    section: "Project",
  },
  changelog: {
    source: "CHANGELOG.md",
    out: "changelog",
    nav: "Changelog",
    section: "Project",
  },
  conduct: {
    source: "CODE_OF_CONDUCT.md",
    out: "code-of-conduct",
    nav: "Code of conduct",
    section: "Project",
  },
  assets: {
    source: "docs/assets.md",
    out: "assets",
    nav: "Images & assets",
    section: "Project",
  },
};

export const sections = [
  { label: "Get started", pages: ["overview", "quickstart", "installing"] },
  { label: "Using DeskWork", pages: ["using", "marginalia", "keyboard", "privacy"] },
  { label: "Reference", pages: ["architecture", "data-model", "api", "probes"] },
  { label: "Help", pages: ["troubleshooting", "support"] },
  { label: "Project", pages: ["contributing", "security", "releasing", "roadmap", "changelog", "conduct", "assets"] },
];