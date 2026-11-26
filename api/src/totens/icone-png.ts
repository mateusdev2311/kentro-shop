import { deflateSync } from 'node:zlib';

// Ícone do app do totem (PWA): fundo na cor da loja e uma sacola branca no centro, desenhada aqui mesmo (sem
// biblioteca de imagem). A sacola fica dentro da área segura dos ícones "maskable" (os 80% do centro).

const TABELA_CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(dados: Buffer): number {
  let c = 0xffffffff;
  for (const b of dados) c = TABELA_CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function bloco(tipo: string, dados: Buffer): Buffer {
  const tamanho = Buffer.alloc(4);
  tamanho.writeUInt32BE(dados.length);
  const corpo = Buffer.concat([Buffer.from(tipo, 'ascii'), dados]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(corpo));
  return Buffer.concat([tamanho, corpo, crc]);
}

/** "#7c3aed" ou "#abc" → [r, g, b]. Inválida → o roxo padrão do catálogo. */
export function rgb(hex: string): [number, number, number] {
  let h = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(hex) ? hex.slice(1) : '7c3aed';
  if (h.length === 3) h = h.replace(/./g, (c) => c + c);
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

/** Ponto (x, y), de 0 a 1, dentro da sacola: corpo arredondado e alça em arco. */
function naSacola(x: number, y: number): boolean {
  // Corpo: um pouco mais largo embaixo, cantos arredondados.
  if (y >= 0.4 && y <= 0.74) {
    const meia = 0.2 + (y - 0.4) * 0.12;
    const r = 0.035;
    const dx = Math.abs(x - 0.5) - (meia - r);
    const dy = y > 0.74 - r ? y - (0.74 - r) : 0;
    if (dx <= 0 && dy <= 0) return true;
    return Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) <= r && Math.abs(x - 0.5) <= meia;
  }
  // Alça: meio anel acima do corpo.
  if (y < 0.4 && y >= 0.24) {
    const d = Math.hypot(x - 0.5, y - 0.4);
    return d >= 0.085 && d <= 0.125;
  }
  return false;
}

const SUBAMOSTRAS = 4;
const cache = new Map<string, Buffer>();

export function iconePng(tamanho: number, cor: string): Buffer {
  const chave = `${tamanho}|${cor}`;
  const pronto = cache.get(chave);
  if (pronto) return pronto;
  const [r, g, b] = rgb(cor);
  const linha = 1 + tamanho * 3;
  const bruto = Buffer.alloc(linha * tamanho);
  for (let py = 0; py < tamanho; py++) {
    bruto[py * linha] = 0; // filtro "nenhum"
    for (let px = 0; px < tamanho; px++) {
      // Borda suave: só o pixel com cantos dentro e fora da sacola é subamostrado (o resto é todo fundo ou todo sacola).
      const cantos = [naSacola(px / tamanho, py / tamanho), naSacola((px + 1) / tamanho, py / tamanho), naSacola(px / tamanho, (py + 1) / tamanho), naSacola((px + 1) / tamanho, (py + 1) / tamanho)];
      let a = cantos[0] ? 1 : 0;
      if (cantos.some((c) => c !== cantos[0])) {
        let dentro = 0;
        for (let sy = 0; sy < SUBAMOSTRAS; sy++)
          for (let sx = 0; sx < SUBAMOSTRAS; sx++) if (naSacola((px + (sx + 0.5) / SUBAMOSTRAS) / tamanho, (py + (sy + 0.5) / SUBAMOSTRAS) / tamanho)) dentro++;
        a = dentro / (SUBAMOSTRAS * SUBAMOSTRAS);
      }
      const i = py * linha + 1 + px * 3;
      bruto[i] = Math.round(r + (255 - r) * a);
      bruto[i + 1] = Math.round(g + (255 - g) * a);
      bruto[i + 2] = Math.round(b + (255 - b) * a);
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(tamanho, 0);
  ihdr.writeUInt32BE(tamanho, 4);
  ihdr[8] = 8; // bits por canal
  ihdr[9] = 2; // RGB
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    bloco('IHDR', ihdr),
    bloco('IDAT', deflateSync(bruto)),
    bloco('IEND', Buffer.alloc(0)),
  ]);
  if (cache.size > 200) cache.clear();
  cache.set(chave, png);
  return png;
}
