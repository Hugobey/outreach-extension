import type { SheetData } from "./types.ts";

export const STANDARD_SAMPLE: SheetData = {
  spreadsheetId: "sample-standard",
  title: "Sample prospects",
  sheetTitle: "Prospects",
  mode: "sample",
  headers: ["Company", "Contact", "Email", "Website", "App URL", "Industry"],
  rows: [
    ["Northstar Lab", "Maya Ellison", "maya@northstar.example", "https://northstar.example", "https://apps.apple.com/us/app/northstar-focus/id000000001", "Health & Fitness"],
    ["Northstar Lab", "Northstar Lab", "hello@northstar.example", "https://northstar.example", "https://play.google.com/store/apps/details?id=app.northstar", "Health & Fitness"],
    ["Kindred Walks", "", "walks@kindred.example", "https://kindred.example", "https://apps.apple.com/app/id000000002", "Health"],
    ["Paper Kite", "Jonah Hale", "jonah@paperkite.example", "", "https://apps.apple.com/app/id000000003", "Productivity"],
    ["Lumen Studio", "Hannah Cho", "hannah@lumenstudio.example", "https://lumenstudio.example", "", "Lifestyle"],
    ["Orbit Games", "Sam Ortiz", "sam-at-orbit.example", "https://orbit.example", "https://apps.apple.com/app/id000000004", "Games"],
    ["Pico Mint", "Ada Brooks", "ada@mailbox-unknown.example", "https://pico.example", "https://apps.apple.com/app/id000000005", "Education"],
    ["Harbor Note", "Harbor Note", "optout@example.com", "https://harbor.example", "https://apps.apple.com/app/id000000006", "Productivity"],
  ],
};

export const AWKWARD_SAMPLE: SheetData = {
  spreadsheetId: "sample-awkward",
  title: "Sample with awkward headers",
  sheetTitle: "Leads",
  mode: "sample",
  headers: ["Email Address", "App Name", "Website URL", "First Name", "Category", "Name"],
  rows: [
    ["ada@northbeam.example", "Northbeam", "northbeam.example", "Ada", "Fitness", "Ada Brooks"],
    ["team@pico.example", "Pico Mint", "https://pico.example", "", "Games", "Pico Mint"],
    ["jon@kindred.example", "Kindred Walks", "https://kindred.example", "Jon", "Health", "Jon Hale"],
    ["not-an-email", "Orbit", "https://orbit.example", "Sam", "Games", "Orbit Games"],
  ],
};

export const SAMPLE_OPT_OUT = "optout@example.com";
