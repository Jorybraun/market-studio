import { expect, it } from "vitest";
import { html } from "../../lib/ingest/extract";

it("reads a published JobPosting when the page body is a script shell", () => {
  const page = html(
    `<!doctype html>
     <html>
       <head>
         <title>Forward Deployed Engineer @ Example</title>
         <meta name="description" content="Short fallback description." />
         <script type="application/ld+json">${JSON.stringify({
           "@context": "https://schema.org/",
           "@type": "JobPosting",
           title: "Forward Deployed Engineer",
           datePosted: "2026-12-18",
           hiringOrganization: { "@type": "Organization", name: "Example Ltd" },
           jobLocation: {
             "@type": "Place",
             address: {
               "@type": "PostalAddress",
               addressLocality: "London",
               addressCountry: "GB",
             },
           },
           description:
             "<p>You write production code with customers in London.</p>",
         })}</script>
       </head>
       <body>
         <noscript>You need to enable JavaScript to run this app.</noscript>
         <div id="root"></div>
         <script>window.__app = { title: "Forward Deployed Engineer" };</script>
       </body>
     </html>`,
    "https://jobs.example.test/example/role",
  );
  expect(page.title).toBe("Forward Deployed Engineer @ Example");
  expect(page.text).toContain("Forward Deployed Engineer");
  expect(page.text).toContain("Example Ltd");
  expect(page.text).toContain("London, GB");
  expect(page.text).toContain(
    "You write production code with customers in London.",
  );
  expect(page.text).not.toContain("window.__app");
});

it("keeps ordinary page text and does not invent a posting", () => {
  const page = html(
    "<title>Advisory</title><p>We identify acquisition targets.</p>",
    "https://adviser.example.test/",
  );
  expect(page.text).toBe("We identify acquisition targets.");
});

it("does not repeat a visible job description from JSON-LD", () => {
  const description = "You write production code with customers in London.";
  const page = html(
    `<title>Forward Deployed Engineer</title>
     <p>${description}</p>
     <script type="application/ld+json">${JSON.stringify({
       "@type": "JobPosting",
       title: "Forward Deployed Engineer",
       hiringOrganization: { name: "Example Ltd" },
       description: `<p>${description}</p>`,
     })}</script>`,
    "https://jobs.example.test/example/role",
  );
  expect(page.text).toBe(description);
  expect(page.text.split(description)).toHaveLength(2);
});

it("uses the published description when a script shell has no JobPosting", () => {
  const page = html(
    `<title>Careers</title>
     <meta name="description" content="Open roles in London." />
     <body><noscript>You need to enable JavaScript to run this app.</noscript></body>`,
    "https://example.test/careers",
  );
  expect(page.text).toBe("Open roles in London.");
});
