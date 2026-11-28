import { test } from "node:test";
import assert from "node:assert/strict";
import { slugify } from "../src/slugify.mjs";

test("lowercases and joins words with one dash", () => {
  assert.equal(slugify("Hello World"), "hello-world");
});

test("collapses runs of separators", () => {
  assert.equal(slugify("Hello,   World!!"), "hello-world");
});

test("trims leading and trailing dashes", () => {
  assert.equal(slugify("  --Pager 99--  "), "pager-99");
});

test("returns an empty string for input with no letters or digits", () => {
  assert.equal(slugify("!!!"), "");
});
