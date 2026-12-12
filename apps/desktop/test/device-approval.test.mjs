import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import ts from "typescript";

const source = await readFile(new URL("../src/components/device-approval.tsx", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS } });
const details = { enrollmentId: "request", deviceId: "device", fingerprint: "a".repeat(64), expiresAt: "2030-01-01T00:00:00Z" };

function harness(failApproval = false) {
  let cursor = 0;
  const state = [], calls = [];
  const element = (type, props) => ({ type, props });
  const modules = {
    "react/jsx-runtime": { jsx: element, jsxs: element },
    react: {
      useState(initial) {
        const key = cursor++;
        if (!(key in state)) state[key] = initial;
        return [state[key], value => { state[key] = value; }];
      },
      useRef(initial) { const key = cursor++; if (!(key in state)) state[key] = { current: initial }; return state[key]; },
    },
    "@127vaults/ui": { Button: "button", Input: "input" },
    "@tauri-apps/api/core": {
      async invoke(command, args) {
        calls.push({ command, args: JSON.parse(JSON.stringify(args)) });
        if (command === "device_inspect_enrollment") return details;
        if (failApproval) throw Error("Enrollment changed");
        return { approved: true };
      },
    },
  };
  const exports = {};
  vm.runInNewContext(outputText, { exports, require: name => modules[name] });
  const render = () => { cursor = 0; return exports.DeviceApproval({ errorMessage: error => error.message }); };
  function find(node, predicate) {
    if (!node || typeof node !== "object") return;
    if (predicate(node)) return node;
    const children = node.props?.children;
    for (const child of Array.isArray(children) ? children : [children]) {
      const match = find(child, predicate);
      if (match) return match;
    }
  }
  return { calls, find, render, click: label => find(render(), n => n.props?.children === label)?.props.onClick(), enter: value => find(render(), n => n.type === "input").props.onChange({ target: { value } }), submit: async () => { find(render(), n => n.type === "form").props.onSubmit({ preventDefault() {} }); await new Promise(resolve => setImmediate(resolve)); } };
}

test("Desktop requires an explicit approval of the reviewed enrollment", async () => {
  const ui = harness();
  ui.click("Approve a new device");
  ui.enter("bad");
  await ui.submit();
  assert.equal(ui.calls.length, 0);
  assert.ok(ui.find(ui.render(), n => n.props?.role === "alert"));
  ui.enter(" abcdefgh ");
  await ui.submit();
  assert.deepEqual(ui.calls, [{ command: "device_inspect_enrollment", args: { code: "ABCDEFGH" } }]);
  ui.click("Approve this device");
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(ui.calls.at(-1), { command: "device_approve_enrollment", args: {
    code: "ABCDEFGH", enrollmentId: details.enrollmentId, deviceId: details.deviceId, fingerprint: details.fingerprint,
  } });
  assert.match(ui.find(ui.render(), n => n.props?.role === "status").props.children, /Check approval/);
});

test("Desktop clears a failed review and never approves it again without reinspection", async () => {
  const ui = harness(true);
  ui.click("Approve a new device");
  ui.enter("ABCDEFGH");
  await ui.submit();
  ui.click("Approve this device");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(ui.calls.length, 2);
  assert.match(ui.find(ui.render(), n => n.props?.role === "alert").props.children, /Enrollment changed/);
  assert.equal(ui.click("Approve this device"), undefined);
  assert.equal(ui.calls.length, 2);
});
