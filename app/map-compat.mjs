// PDF.js uses Map and WeakMap upsert methods added after Chromium 143.
// This module runs only inside the reader page and its own PDF worker.
for (const prototype of [Map.prototype, WeakMap.prototype]) {
  if (!prototype.getOrInsertComputed) {
    Object.defineProperty(prototype, "getOrInsertComputed", {configurable:true,writable:true,
      value(key,create) {
        if (this.has(key)) return this.get(key);
        const value = create(key);
        this.set(key,value);
        return value;
      }
    });
  }
  if (!prototype.getOrInsert) {
    Object.defineProperty(prototype, "getOrInsert", {configurable:true,writable:true,
      value(key,value) {
        if (this.has(key)) return this.get(key);
        this.set(key,value);
        return value;
      }
    });
  }
}
