const ready = new Promise((resolve, reject) => {
  const request = indexedDB.open("readingdesk", 1);
  request.onupgradeneeded = () => {
    for (const name of ["papers", "answers", "cards", "settings"]) {
      request.result.createObjectStore(name, {keyPath: "id"});
    }
  };
  request.onerror = () => reject(request.error);
  request.onsuccess = () => resolve(request.result);
});

async function access(name, mode, operation) {
  const db = await ready;
  return new Promise((resolve, reject) => {
    const tx = db.transaction(name, mode);
    const req = operation(tx.objectStore(name));
    tx.oncomplete = () => resolve(req.result);
    tx.onabort = () => reject(tx.error || new Error("本地保存失败，请检查电脑剩余存储空间。"));
    tx.onerror = () => reject(tx.error);
  });
}
export const list = name => access(name, "readonly", s => s.getAll());
export const get = (name,id) => access(name, "readonly", s => s.get(id));
export const put = (name,row) => access(name, "readwrite", s => s.put(row));
export const remove = (name,id) => access(name, "readwrite", s => s.delete(id));
export const listPractice = () => access("settings", "readonly", s => s.getAll(IDBKeyRange.bound("practice/","practice/\uffff")));

export async function resetChoiceAnswers(ids) {
  const db = await ready;
  return new Promise((resolve,reject) => {
    const tx = db.transaction("answers","readwrite");
    const answers = tx.objectStore("answers"), changes = new Map();
    for (const id of ids) {
      const read = answers.get(id);
      read.onsuccess = () => {
        const row = read.result;
        if (!row || (!row.value && !row.checked && !row.excluded?.length)) return;
        if (row.everWrong || row.unsure || row.redo) {
          // Keep the review entry, including its last answer and correction status.
          const cleared = {...row,value:"",checked:false};
          if (row.value && !row.review) cleared.review = {value:row.value,checked:row.checked};
          delete cleared.excluded;
          answers.put(cleared); changes.set(id,cleared);
        } else {
          answers.delete(id); changes.set(id,null);
        }
      };
    }
    tx.oncomplete = () => resolve(changes);
    tx.onabort = () => reject(tx.error || new Error("未能清空选项，请重试。"));
  });
}
