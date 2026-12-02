/**
 * The homepage FAQ. One list feeds both the visible FAQ section and the page's `FAQPage` JSON-LD,
 * because structured data must match what a visitor can read on the page. Answers are plain text
 * for that reason; the optional link renders after the answer on the page only.
 */
export interface FaqItem {
  question: string;
  answer: string;
  link?: { href: string; label: string };
}

export const FAQ: readonly FaqItem[] = [
  {
    question: "What is 3D analytics?",
    answer:
      "3D analytics measures how people behave inside a 3D scene: where they look, which objects they click, where they move, what they never notice, and how well the scene runs on their device. It does for product viewers, configurators, browser games, digital twins and WebXR apps what web analytics does for pages.",
    link: { href: "/docs/learn/", label: "The full explainer" },
  },
  {
    question: "Why can't Google Analytics see inside a three.js or Babylon.js scene?",
    answer:
      "A three.js, Babylon.js or PlayCanvas scene draws into a single <canvas> element. Page analytics tools observe pages, links and DOM elements, so they see one canvas and a pageview, not which object was clicked or where the camera pointed. A 3D analytics connector runs inside the engine and reads the scene itself.",
    link: {
      href: "/docs/learn/google-analytics-3d-scenes/",
      label: "Google Analytics and 3D scenes",
    },
  },
  {
    question: "Which 3D engines does Uptimizr support?",
    answer:
      "Babylon.js, Babylon Lite, three.js, react-three-fiber, PlayCanvas and A-Frame each have a connector, and Unity, Godot and Unreal are supported through their web exports. Every connector emits the same event schema, so heatmaps, reports and replay work the same on every engine.",
    link: { href: "/docs/connectors/overview/", label: "Connector overview" },
  },
  {
    question: "Does Uptimizr work with WebGPU?",
    answer:
      "Yes. The three.js connector accepts a WebGPURenderer, the Babylon.js connector works on WebGPUEngine, Babylon Lite is WebGPU-only, and PlayCanvas is detected on its WebGPU device. Every session records whether it ran on WebGPU or WebGL, so you can see your WebGPU adoption and compare frame rates between the two.",
    link: { href: "/docs/learn/webgpu-analytics/", label: "Analytics for WebGPU apps" },
  },
  {
    question: "Is Uptimizr free and open source?",
    answer:
      "Yes. Uptimizr is open source under the Apache-2.0 license. You run the collector yourself, on a single embedded DuckDB file by default or on Postgres, SQL Server or ClickHouse, so you pay only for your own hosting.",
    link: { href: "/docs/deploy/collector/", label: "Run the collector" },
  },
  {
    question: "Does Uptimizr use cookies or collect personal data?",
    answer:
      "No cookies and no persistent identifier are written to the visitor's device, and no personal data is collected by default. Visitors are counted with a hash that the server computes and rotates daily. Whether you need a consent banner still depends on your jurisdiction and what you choose to capture.",
    link: { href: "/docs/deploy/privacy/", label: "Privacy & configuration" },
  },
];
