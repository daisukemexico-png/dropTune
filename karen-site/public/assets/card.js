// オンライン藤咲軍団 入団許可証。チケットの種別と団員の X の ID は載せない。
export function cardLines(m) {
  return {
    no: m.no == null ? "STAFF" : String(m.no).padStart(4, "0"),
    name: m.name,
    total: `${m.total}枚`,
    joined: m.joined,
    leader: "藤咲かれん",
  };
}

export function shareText(m) {
  return `オンライン藤咲軍団に入団しました！💜\n団員No.${cardLines(m).no}\n@karen_sub310\n#藤咲軍団`;
}

const FONT = '"Mochiy Pop One", "Zen Maru Gothic", sans-serif';
const PURPLE = "#7a55c7", INK = "#4a3570";

function heart(c, x, y, s, color) {
  c.save();
  c.translate(x, y);
  c.scale(s / 100, s / 100);
  c.beginPath();
  c.moveTo(0, 35);
  c.bezierCurveTo(-70, -10, -40, -65, 0, -28);
  c.bezierCurveTo(40, -65, 70, -10, 0, 35);
  c.fillStyle = color;
  c.fill();
  c.restore();
}

function ribbon(c, x, y, s) {
  c.save();
  c.translate(x, y);
  c.scale(s / 100, s / 100);
  c.fillStyle = "#b9a1ec";
  c.strokeStyle = "#fff";
  c.lineWidth = 7;
  for (const d of [-1, 1]) {
    c.beginPath(); c.moveTo(0, 0); c.lineTo(d * 30, 62); c.lineTo(d * 52, 46); c.closePath(); c.stroke(); c.fill();
    c.beginPath(); c.moveTo(0, 0); c.bezierCurveTo(d * 30, -55, d * 80, -40, d * 70, 0); c.bezierCurveTo(d * 80, 36, d * 30, 40, 0, 0); c.stroke(); c.fill();
  }
  c.beginPath(); c.arc(0, 0, 15, 0, Math.PI * 2); c.stroke(); c.fill();
  c.restore();
}

// 幅に収まるまで文字を小さくして中央に書く
function fit(c, text, x, y, maxWidth, size, color) {
  do { c.font = `${size}px ${FONT}`; } while (c.measureText(text).width > maxWidth && --size > 16);
  c.fillStyle = color;
  c.textAlign = "center";
  c.fillText(text, x, y);
}

export async function drawCard(canvas, member) {
  const d = cardLines(member);
  try {
    await Promise.all([
      document.fonts.load('40px "Mochiy Pop One"', `オンライン藤咲軍団入団許可証団員名前枚数日長殿0123456789.STAF${d.name}${d.leader}`),
    ]);
  } catch { /* フォントが読めなくても端末の文字で描く */ }
  const W = 1080, H = 1350, c = canvas.getContext("2d");
  canvas.width = W;
  canvas.height = H;

  const bg = c.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, "#d9ccfa");
  bg.addColorStop(1, "#f3e6fb");
  c.fillStyle = bg;
  c.fillRect(0, 0, W, H);
  c.fillStyle = "#fff";
  c.beginPath(); c.roundRect(56, 56, W - 112, H - 112, 48); c.fill();
  c.strokeStyle = "#b9a1ec"; c.lineWidth = 6; c.setLineDash([18, 14]);
  c.beginPath(); c.roundRect(82, 82, W - 164, H - 164, 34); c.stroke();
  c.setLineDash([]);

  ribbon(c, 160, 150, 120);
  ribbon(c, W - 160, 150, 120);
  heart(c, 160, H - 170, 90, "#c9b4f2");
  heart(c, W - 170, H - 190, 120, "#c9b4f2");

  fit(c, "オンライン藤咲軍団", W / 2, 240, 640, 58, PURPLE);
  fit(c, "入団許可証", W / 2, 360, 820, 104, INK);
  fit(c, `団員 No.${d.no}`, W / 2, 470, 600, 48, PURPLE);

  fit(c, `${d.name} 殿`, W / 2, 620, 840, 86, INK);
  c.fillStyle = "#ffe9a8";
  c.fillRect(180, 648, W - 360, 14);

  fit(c, "あなたを藤咲軍団の団員として", W / 2, 750, 840, 38, INK);
  fit(c, "認めることをここに許可します♡", W / 2, 812, 840, 38, INK);

  fit(c, "チケット枚数", W / 2, 920, 700, 34, PURPLE);
  fit(c, d.total, W / 2, 990, 700, 60, INK);
  fit(c, `入団日　${d.joined}`, W / 2, 1090, 800, 40, INK);
  fit(c, `団長　${d.leader}`, W / 2, 1185, 560, 54, PURPLE);
}
