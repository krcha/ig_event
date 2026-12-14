import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { prepareInstagramCarouselInputs } from "../lib/pipeline/instagram-carousel-input.ts";
import { buildInstagramCarouselImageCoverage, parseCachedInstagramImageCoveragePartial } from "../lib/pipeline/instagram-image-coverage.ts";

const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const urls = ["https://images.apifyusercontent.com/cover.jpg", "https://images.apifyusercontent.com/second.jpg"];
const post = { imageSlides: [{ index: 0, imageUrls: ["https://images.apifyusercontent.com/missing.jpg", urls[0]] },
  { index: 1, imageUrls: [urls[1]] }], imageSlideCount: 2 };
const original = Buffer.from("original raster bytes");
const converted = Buffer.from("normalized provider raster bytes");
const reads = [];
const retained = [];
const dependencies = {
  downloadImage: async (sourceUrl) => {
    reads.push(sourceUrl);
    if (sourceUrl.includes("missing")) throw new Error("HTTP 404");
    return { imageBuffer: original, contentType: "image/jpeg", sourceUrl };
  },
  normalizeToJpeg: async () => ({ imageBuffer: converted, mimeType: "image/jpeg", wasConverted: true }),
};
const retain = async (image) => {
  retained.push(image);
  return { ...image, assetId: `asset-${image.slideIndex}`, storageId: `storage-${image.slideIndex}`,
    url: `https://storage.example/${image.slideIndex}` };
};
const inputs = await prepareInstagramCarouselInputs({ post, dependencies, retain });
assert.equal(inputs.images.length, 2);
assert.deepEqual(inputs.images.map((image) => image.slideIndex), [0, 1]);
assert.equal(inputs.failedSlides.length, 0);
assert.ok(reads.includes(urls[0]) && reads.includes(urls[1]));
assert.ok(inputs.images.every((image) => image.checksumSha256 === sha(original)));
assert.ok(inputs.imageDataUrls.every((dataUrl) => sha(Buffer.from(dataUrl.split(",")[1], "base64")) === sha(converted)));
assert.equal(buildInstagramCarouselImageCoverage(post, inputs.images).complete, true);

const oneUrlPerSlide = { imageSlides: urls.map((url, index) => ({ index, imageUrls: [url] })), imageSlideCount: 2 };
async function simulateFailure(error, { failAgain = false, elapsed = 0 } = {}) {
  let clock = 0;
  const attempts = [];
  const saved = [];
  const result = await prepareInstagramCarouselInputs({
    post: oneUrlPerSlide,
    now: () => clock,
    dependencies: { ...dependencies, downloadImage: async (url, options) => {
      if (url === urls[0]) {
        attempts.push(options);
        clock = elapsed;
        if (attempts.length === 1 || failAgain) throw error;
      }
      return { imageBuffer: original, contentType: "image/jpeg", sourceUrl: url };
    } },
    retain: async image => { saved.push(image.slideIndex); return retain(image); },
  });
  return { result, attempts, saved };
}
const aborted = new Error("Failed to download image after 1 attempts: This operation was aborted");
const recovered = await simulateFailure(aborted, { elapsed: 56000 });
assert.deepEqual(recovered.attempts, [{ maxAttempts: 1, timeoutMs: 5000 }, { maxAttempts: 1, timeoutMs: 4000 }]);
assert.deepEqual(recovered.saved.sort(), [0, 1]);
assert.deepEqual(recovered.result.images.map(image => image.slideIndex), [0, 1]);
assert.deepEqual(recovered.result.failedSlides, []);
const unavailable = await simulateFailure(new Error("fetch failed"), { failAgain: true });
assert.equal(unavailable.attempts.length, 2);
assert.equal(unavailable.result.failedSlides[0].errors.length, 2);
assert.equal((await simulateFailure(aborted, { elapsed: 60000 })).attempts.length, 1);
for (const status of [403, 404, 429, 503]) {
  const error = Object.assign(new Error("Image download failed with status " + status), { status });
  assert.equal((await simulateFailure(error)).attempts.length, 1);
}
assert.equal((await simulateFailure(new Error("Image exceeds byte limit"))).attempts.length, 1);
let claims = 0;
await prepareInstagramCarouselInputs({ post: oneUrlPerSlide, dependencies,
  retain: async () => { claims++; throw aborted; } });
assert.equal(claims, 2);

const duplicated = { imageSlides: [{ index: 0, imageUrls: [urls[0]] }, { index: 1, imageUrls: [urls[0]] }], imageSlideCount: 2 };
const repeated = await prepareInstagramCarouselInputs({ post: duplicated, dependencies, retain });
assert.equal(repeated.images.length, 2);
assert.equal(repeated.imageDataUrls.length, 2);
assert.equal(buildInstagramCarouselImageCoverage(duplicated, repeated.images).complete, true);
const videoPost = { ...duplicated, imageSlides: duplicated.imageSlides.map((slide) => ({ ...slide, mediaType: "video" })) };
const videoCoverage = buildInstagramCarouselImageCoverage(videoPost, repeated.images);
assert.equal(videoCoverage.complete, false, "A video thumbnail cannot certify unseen video content.");
assert.deepEqual(videoCoverage.videoSlideIndexes, [0, 1]);

const partial = await prepareInstagramCarouselInputs({ post, dependencies,
  retain: async (image) => { if (image.slideIndex === 1) throw new Error("storage unavailable"); return retain(image); } });
assert.deepEqual(partial.images.map((image) => image.slideIndex), [0]);
assert.deepEqual(partial.failedSlides.map((slide) => slide.slideIndex), [1]);
assert.equal(partial.imageDataUrls.length, 1);
assert.equal(buildInstagramCarouselImageCoverage(post, partial.images).complete, false);

const forged = await prepareInstagramCarouselInputs({ post: duplicated, dependencies,
  retain: async (image) => ({ ...await retain(image), checksumSha256: "f".repeat(64) }) });
assert.equal(forged.images.length, 0);
assert.equal(forged.imageDataUrls.length, 0);
assert.equal(forged.failedSlides.length, 2);

const clipped = { imageSlides: Array.from({ length: 21 }, (_, index) => ({ index, imageUrls: [urls[0]] })), imageSlideCount: 21 };
const capped = await prepareInstagramCarouselInputs({ post: clipped, dependencies, retain });
assert.equal(capped.images.length, 20);
assert.equal(buildInstagramCarouselImageCoverage(clipped, capped.images).complete, false);

const cache = JSON.stringify({ _extractionPolicyVersion: "event_quality_v1", _carouselMedia: { version: 1, knownSlideCount: 2,
  images: inputs.images.map(({ slideIndex, sourceUrl, checksumSha256 }) => ({ slideIndex, sourceUrl, checksumSha256 })) } });
assert.equal(parseCachedInstagramImageCoveragePartial(cache, { imageSlides: post.imageSlides.map((slide) => ({ ...slide,
  imageUrls: [`https://images.apifyusercontent.com/rotated-${slide.index}.jpg`] })), imageSlideCount: 2 }), false);
assert.equal(parseCachedInstagramImageCoveragePartial(cache, { imageSlides: [...post.imageSlides,
  { index: 2, imageUrls: ["https://images.apifyusercontent.com/new.jpg"] }], imageSlideCount: 3 }), true);
assert.equal(parseCachedInstagramImageCoveragePartial(cache, videoPost), true);
console.log("Carousel input QA passed: all slides, alternate URLs, independent checksums, retained-only inputs, repeated images, partial failures, bounds, immutable CDN refresh.");
