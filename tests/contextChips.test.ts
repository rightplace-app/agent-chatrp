import { describe, expect, it } from "vitest";
import { addChip, withContext } from "../page/acp/contextChips.js";

const a = { rpid: "rpid:aaaa1111", title: "Spec doc", kind: "resource", line: "Spec doc — rpid:aaaa1111 (read it with rprp context rpid:aaaa1111)" };
const b = { rpid: "rpid:bbbb2222", title: "Tasks", kind: "resource", line: "Tasks — rpid:bbbb2222" };

describe("context chips", () => {
  it("keeps one chip per rpid, in drop order", () => {
    let chips = addChip([], a);
    chips = addChip(chips, b);
    chips = addChip(chips, { ...a, title: "again" });
    expect(chips.map((c) => c.rpid)).toEqual([a.rpid, b.rpid]);
    expect(chips[0].title).toBe("Spec doc");
  });

  it("ignores a drop without an rpid and fills a missing title and line", () => {
    expect(addChip([], { ...a, rpid: "" })).toEqual([]);
    const [c] = addChip([], { rpid: "rpid:cccc3333", title: "", kind: "", line: "" });
    expect(c.title).toBe("rpid:cccc3333");
    expect(c.line).toBe("rpid:cccc3333");
  });

  it("puts each chip's line before the text, one per line", () => {
    expect(withContext("Summarize these", [a, b])).toBe(`${a.line}\n${b.line}\n\nSummarize these`);
    expect(withContext("", [a])).toBe(a.line);
    expect(withContext("Hi", [])).toBe("Hi");
  });
});
