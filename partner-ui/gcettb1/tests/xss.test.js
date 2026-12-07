"use strict";

const fs = require("fs");
const path = require("path");
const vm = require("vm");
const assert = require("assert");

const htmlPath = path.join(__dirname, "..", "index.html");
const html = fs.readFileSync(htmlPath, "utf8");

function extract(start, end) {
  const a = html.indexOf(start);
  const b = html.indexOf(end, a + start.length);

  assert.notStrictEqual(a, -1, "Missing source: " + start);
  assert.notStrictEqual(b, -1, "Missing end marker: " + end);
  assert.ok(b > a, "Invalid source boundaries: " + start);

  return html.slice(a, b);
}

const helpers = extract("function urlBase()", "function sanitizeNoticeHtml(");
const compression = extract(
  "function compressImageFile(",
  "function saveState("
);

let imageInstances = 0;
let elementCreations = 0;
let callbackValue;

const sandbox = {
  URL,
  location: {
    protocol: "https:",
    href: "https://site.test/partner-ui/"
  },
  FileReader: class {
    readAsDataURL() {
      this.onload({ target: { result: "javascript:alert(1)" } });
    }
  },
  Image: class {
    constructor() {
      imageInstances++;
    }
    set src(value) {
      throw new Error("Unsafe image source reached Image.src: " + value);
    }
  },
  document: {
    createElement() {
      elementCreations++;
      throw new Error("Unexpected DOM element creation");
    }
  }
};

vm.runInNewContext(
  helpers + "\n" + compression +
  "\nglobalThis.__test = { safeHttpUrl, safeImgSrc, compressImageFile };",
  sandbox
);

const { safeHttpUrl, safeImgSrc, compressImageFile } = sandbox.__test;

let passed = 0;

function test(name, fn) {
  try {
    fn();
    passed++;
    console.log("PASS " + name);
  } catch (error) {
    console.error("FAIL " + name + "\n" + error.stack);
    process.exitCode = 1;
  }
}

// HTTP URL validation
test("accepts HTTPS URLs", () => {
  assert.strictEqual(
    safeHttpUrl("https://example.com/page"),
    "https://example.com/page"
  );
});

test("accepts HTTP URLs", () => {
  assert.strictEqual(
    safeHttpUrl("http://example.com/page"),
    "http://example.com/page"
  );
});

test("accepts same-origin relative paths", () => {
  assert.strictEqual(safeHttpUrl("/images/photo.jpg"), "/images/photo.jpg");
});

test("accepts same-origin query-relative URLs", () => {
  assert.strictEqual(safeHttpUrl("?view=gallery"), "?view=gallery");
});

test("rejects javascript URLs", () => {
  assert.strictEqual(safeHttpUrl("javascript:alert(1)"), "");
});

test("rejects data URLs as ordinary links", () => {
  assert.strictEqual(safeHttpUrl("data:text/html,hello"), "");
});

test("rejects file URLs", () => {
  assert.strictEqual(safeHttpUrl("file:///etc/passwd"), "");
});

test("rejects mailto URLs", () => {
  assert.strictEqual(safeHttpUrl("mailto:test@example.com"), "");
});

test("rejects protocol-relative external URLs", () => {
  assert.strictEqual(safeHttpUrl("//evil.example/path"), "");
});

test("rejects backslash protocol-relative URLs", () => {
  assert.strictEqual(safeHttpUrl("\\\\evil.example\\path"), "");
});

test("rejects URLs containing credentials", () => {
  assert.strictEqual(
    safeHttpUrl("https://user:pass@example.com/"),
    ""
  );
});

test("rejects malformed HTTPS URLs", () => {
  assert.strictEqual(safeHttpUrl("https://"), "");
});

test("rejects control characters", () => {
  assert.strictEqual(safeHttpUrl("https://example.com/\npath"), "");
});

test("rejects unsupported scheme-like relative input", () => {
  assert.strictEqual(safeHttpUrl("javascript:alert(1)"), "");
});

test("rejects empty input", () => {
  assert.strictEqual(safeHttpUrl(""), "");
});

// Image source validation
test("accepts a valid PNG base64 data URL", () => {
  assert.strictEqual(
    safeImgSrc("data:image/png;base64,iVBORw0KGgo="),
    "data:image/png;base64,iVBORw0KGgo="
  );
});

test("accepts a valid JPEG base64 data URL", () => {
  assert.strictEqual(
    safeImgSrc("data:image/jpeg;base64,/9j/4AAQ"),
    "data:image/jpeg;base64,/9j/4AAQ"
  );
});

test("rejects SVG data URLs", () => {
  assert.strictEqual(
    safeImgSrc("data:image/svg+xml,<svg></svg>"),
    ""
  );
});

test("rejects HTML data URLs", () => {
  assert.strictEqual(safeImgSrc("data:text/html,hello"), "");
});

test("rejects javascript image sources", () => {
  assert.strictEqual(safeImgSrc("javascript:alert(1)"), "");
});

test("accepts HTTPS image URLs", () => {
  assert.strictEqual(
    safeImgSrc("https://cdn.example.com/photo.jpg"),
    "https://cdn.example.com/photo.jpg"
  );
});

test("rejects protocol-relative image URLs", () => {
  assert.strictEqual(safeImgSrc("//evil.example/image.png"), "");
});

test("accepts same-origin blob URLs", () => {
  assert.strictEqual(
    safeImgSrc("blob:https://site.test/12345678"),
    "blob:https://site.test/12345678"
  );
});

test("rejects cross-origin blob URLs", () => {
  assert.strictEqual(
    safeImgSrc("blob:https://evil.example/12345678"),
    ""
  );
});

// Upload validation
test("invalid FileReader result returns empty callback without creating Image", () => {
  callbackValue = undefined;
  imageInstances = 0;
  elementCreations = 0;

  compressImageFile({}, 1100, 0.8, value => {
    callbackValue = value;
  });

  assert.strictEqual(callbackValue, "");
  assert.strictEqual(imageInstances, 0);
  assert.strictEqual(elementCreations, 0);
});


// Rich-text link insertion handlers: source-level regression checks.
const linkHandlers = [
  {
    name: "Notice editor",
    start: "if (insertLinkBtn && editorEl && linkBar)",
    end: "if (togglePreviewBtn",
    input: "linkUrlInput"
  },
  {
    name: "Event editor",
    start: "if (insertEvLinkBtn && evEditor && evLinkBar)",
    end: "if (toggleEvPreview",
    input: "evLinkUrlInput"
  },
  {
    name: "Gallery editor",
    start: "if (insertGalLink && galEditor && galLinkBar)",
    end: "if (toggleGalPreview",
    input: "galLinkUrlInput"
  },
  {
    name: "Video editor",
    start: "if (insertVidLink && vidEditor && vidLinkBar)",
    end: "if (toggleVidPreview",
    input: "vidLinkUrlInput"
  }
];

for (const handler of linkHandlers) {
  test(handler.name + " validates URL before insertion and escapes link HTML", () => {
    const start = html.indexOf(handler.start);
    const end = html.indexOf(handler.end, start + handler.start.length);

    assert.notStrictEqual(start, -1, "Handler start missing");
    assert.notStrictEqual(end, -1, "Handler end missing");
    assert.ok(end > start, "Invalid handler boundaries");

    const block = html.slice(start, end);

    const validation = block.indexOf(
      `safeHttpUrl((document.getElementById("${handler.input}").value || "").trim())`
    );
    const rejection = block.indexOf("if (!url)");
    const insertion = block.indexOf('document.execCommand("insertHTML"');
    const escaping = block.indexOf("escapeHtml(url)");
    const safeRel = block.indexOf('rel="noopener noreferrer"');

    assert.ok(validation !== -1, "URL is not validated");
    assert.ok(rejection > validation, "Invalid URL guard missing or misplaced");
    assert.ok(insertion > rejection, "Link insertion missing or occurs before validation");
    assert.ok(escaping !== -1, "Validated URL is not HTML-escaped");
    assert.ok(safeRel !== -1, "noopener noreferrer missing");
  });
}


// HTML parsing and notice sanitization regression checks.
test("stripHtmlToText parses through an inert template", () => {
  const block = extract(
    "function stripHtmlToText(",
    "function syncBodyScrollLock("
  );

  assert.ok(block.includes('document.createElement("template")'));
  assert.ok(block.includes("template.content.textContent"));
  assert.ok(!block.includes('document.createElement("div")'));
  assert.ok(!block.includes("div.innerHTML"));
});

test("notice sanitizer validates anchor URLs with safeHttpUrl", () => {
  const block = extract(
    "function sanitizeNoticeHtml(",
    "function stripHtmlToText("
  );

  assert.ok(block.includes('safeHttpUrl(child.getAttribute("href") || "")'));
  assert.ok(block.includes('child.setAttribute("target", "_blank")'));
  assert.ok(block.includes('child.setAttribute("rel", "noopener noreferrer")'));
});

test("notice sanitizer removes original attributes before restoring safe link attributes", () => {
  const block = extract(
    "function sanitizeNoticeHtml(",
    "function stripHtmlToText("
  );

  const hrefValidation = block.indexOf("const href =");
  const attributeRemoval = block.indexOf("child.removeAttribute(attr.name)");
  const safeHrefRestore = block.indexOf('child.setAttribute("href", href)');
  const targetRestore = block.indexOf('child.setAttribute("target", "_blank")');

  assert.ok(hrefValidation !== -1);
  assert.ok(attributeRemoval > hrefValidation);
  assert.ok(safeHrefRestore > attributeRemoval);
  assert.ok(targetRestore > safeHrefRestore);
});


// Staff authentication field helper regression checks.
const authFieldSource = extract(
  "function authField(label, name, type, extra)",
  "const AUTH_ERR"
);

const authSandbox = {
  escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, character => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;"
    })[character]);
  }
};

vm.runInNewContext(
  authFieldSource + "\nglobalThis.__authField = authField;",
  authSandbox
);
const authFieldUnderTest = authSandbox.__authField;

test("authField preserves valid email field markup", () => {
  const output = authFieldUnderTest(
    "Email", "email", "email", 'autocomplete="username"'
  );
  assert.ok(output.includes('name="email" type="email"'));
  assert.ok(output.includes('autocomplete="username"'));
  assert.ok(output.includes(">Email</span>"));
});

test("authField escapes HTML in labels", () => {
  const output = authFieldUnderTest(
    '<img src=x onerror=alert(1)>', "email", "email", 'autocomplete="username"'
  );
  assert.ok(output.includes("&lt;img src=x onerror=alert(1)&gt;"));
  assert.ok(!output.includes("<img"));
});

test("authField rejects unsafe name and type attributes", () => {
  const output = authFieldUnderTest(
    "Email", 'email" autofocus onfocus="alert(1)',
    'text" onfocus="alert(1)', 'autocomplete="username"'
  );
  assert.ok(output.includes('name="" type="text"'));
  assert.ok(!output.includes("onfocus"));
});

test("authField rejects unapproved extra attributes", () => {
  const output = authFieldUnderTest(
    "Email", "email", "email",
    'autocomplete="username" autofocus onfocus="alert(1)'
  );
  assert.ok(!output.includes("autofocus"));
  assert.ok(!output.includes("onfocus"));
});


// Authentication button and note helper regression checks.
const authTextSource = extract(
  "const AUTH_BTN =",
  "const CODE_FIELD ="
);

vm.runInNewContext(
  authTextSource +
  "\nglobalThis.__authText = { AUTH_BTN, AUTH_NOTE };",
  authSandbox
);

const { AUTH_BTN, AUTH_NOTE } = authSandbox.__authText;

test("AUTH_BTN escapes untrusted HTML", () => {
  const output = AUTH_BTN('<img src=x onerror=alert(1)>');
  assert.ok(output.includes("&lt;img src=x onerror=alert(1)&gt;"));
  assert.ok(!output.includes("<img"));
});

test("AUTH_NOTE escapes untrusted HTML", () => {
  const output = AUTH_NOTE('<svg onload=alert(1)>');
  assert.ok(output.includes("&lt;svg onload=alert(1)&gt;"));
  assert.ok(!output.includes("<svg"));
});

test("AUTH_BTN renders Verify & enable as plain text", () => {
  const output = AUTH_BTN("Verify & enable");
  assert.ok(output.includes("Verify &amp; enable"));
  assert.ok(!output.includes("&amp;amp;"));
});

console.log(
  "\nXSS TESTS: " + passed + " passed, " +
  (process.exitCode ? "FAILURES PRESENT" : "0 failed")
);
