import assert from "node:assert/strict";
import { test } from "node:test";
import {
  STUDY_DOCUMENT_MAX_BYTES,
  STUDY_VIDEO_MAX_BYTES,
  UPLOAD_ACCEPT,
  UPLOAD_FORMATS,
  isPlainTextMedia,
  studyFileLimit,
  validateStudyFile,
} from "../src/features/uploads/file-policy";

const kb = (n: number) => n * 1024;
const mb = (n: number) => n * 1024 * 1024;

test("Tencent-preview Office families and native documents are available", () => {
  assert.equal(validateStudyFile({ name: "报告.doc", size: kb(40), type: "application/msword" }), "application/msword");
  assert.equal(validateStudyFile({ name: "课件.ppt", size: kb(80), type: "application/vnd.ms-powerpoint" }), "application/vnd.ms-powerpoint");
  assert.equal(validateStudyFile({ name: "说明.md", size: 200, type: "text/markdown" }), "text/markdown");
  assert.equal(validateStudyFile({ name: "成绩.xls", size: kb(12), type: "" }), "application/vnd.ms-excel");
  assert.equal(validateStudyFile({ name: "成绩.xlsx", size: kb(20), type: "" }), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  for (const extension of [".docx", ".pptx", ".md", ".xlsx"]) {
    assert.ok(UPLOAD_ACCEPT.includes(extension), `chooser missing ${extension}`);
  }
  const accepted = new Set(UPLOAD_ACCEPT.split(","));
  for (const extension of [".ppt", ".doc", ".xls"]) assert.equal(accepted.has(extension), true);
  assert.match(UPLOAD_FORMATS, /DOC/);
  assert.match(UPLOAD_FORMATS, /PPT/);
  assert.match(UPLOAD_FORMATS, /MD/);
});

test("Office conversion input follows Tencent Cloud's 200MB limit", () => {
  for (const mime of ["application/msword", "application/vnd.ms-powerpoint", "application/vnd.ms-excel"]) {
    assert.equal(studyFileLimit(mime), mb(200));
  }
  assert.throws(() => validateStudyFile({ name: "超限.doc", size: mb(200) + 1, type: "application/msword" }));
});

test("documents may be up to 500MB while video stays at 512MB", () => {
  assert.equal(STUDY_DOCUMENT_MAX_BYTES, mb(500));
  assert.equal(STUDY_VIDEO_MAX_BYTES, mb(512));
  assert.equal(studyFileLimit("application/pdf"), mb(500));
  assert.equal(studyFileLimit("video/mp4"), mb(512));
  assert.equal(validateStudyFile({ name: "题库.pdf", size: mb(215), type: "application/pdf" }), "application/pdf");
  assert.equal(validateStudyFile({ name: "题库.pdf", size: mb(500), type: "application/pdf" }), "application/pdf");
  assert.throws(() => validateStudyFile({ name: "题库.pdf", size: mb(500) + 1, type: "application/pdf" }));
  assert.throws(() => validateStudyFile({ name: "超限.mp4", size: mb(512) + 1, type: "video/mp4" }));
});

test("markdown notes share the local plain-text parse path", () => {
  assert.equal(isPlainTextMedia("text/plain"), true);
  assert.equal(isPlainTextMedia("text/markdown"), true);
  assert.equal(isPlainTextMedia("application/msword"), false);
});

test("Chromium WebM container MIME uses the supported audio WebM upload contract", () => {
  assert.equal(validateStudyFile({name:"课堂录音.webm",size:kb(400),type:"video/webm"}), "audio/webm");
  assert.equal(validateStudyFile({name:"课堂录音.webm",size:mb(20),type:"video/webm"}), "audio/webm");
  assert.throws(() => validateStudyFile({name:"超限录音.webm",size:mb(512)+1,type:"video/webm"}));
  assert.throws(() => validateStudyFile({name:"视频.mp4",size:kb(400),type:"video/webm"}), /文件类型与扩展名不一致/);
});
