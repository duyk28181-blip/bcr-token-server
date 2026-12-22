'use strict';
// Bản thay thế: dùng xác suất lý thuyết của Baccarat, KHÔNG dự đoán được ván sau.
const P = { pB: 0.4586, pP: 0.4462, pT: 0.0952 };

const newModel = () => ({ tails: {} });
const cleanModel = (m) => (m && typeof m.tails === 'object' && m.tails ? m : newModel());

// Trả về vị trí ván mới đầu tiên trong `now`, hoặc -1 nếu là shoe mới
function align(old, now) {
  if (now.startsWith(old)) return old.length;
  for (let k = 1; k <= old.length - 10; k++) {
    if (now.startsWith(old.slice(k))) return old.length - k;
  }
  return -1;
}

const judge = (pick, result) => (result === 'T' ? 'hoa' : pick === result ? 'win' : 'lose');

function learnTable(model, ban, seq) {
  model.tails[ban] = seq.slice(-20);
}

function predictNext() {
  return {
    code: 'B',
    name: 'Banker',
    tile: 50.7, // % Banker thắng, không tính Hòa
    ...P,
    why: ['Xác suất cố định theo luật chơi, không dựa vào cầu'],
  };
}

const scoreOf = () => ({ verdict: 'Không có lợi thế dự đoán' });

module.exports = { newModel, cleanModel, align, judge, learnTable, predictNext, scoreOf };
