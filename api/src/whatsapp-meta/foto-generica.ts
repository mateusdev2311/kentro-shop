import { deflateSync } from 'zlib';
import { FotoMeta } from './cliente-meta';

// Imagem neutra (fundo claro com um quadro cinza ao centro) para o exemplo do template quando o catálogo não tem
// foto JPG/PNG. A Meta só usa o exemplo para avaliar o template; cada envio leva as fotos dos produtos escolhidos.

const LADO = 800;
const FUNDO = [0xf2, 0xf2, 0xf2];
const QUADRO = [0xc8, 0xc8, 0xc8];
const MARGEM = 200;

const TABELA_CRC = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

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

let cache: FotoMeta | null = null;

export function fotoGenerica(): FotoMeta {
  if (cache) return cache;
  const linha = 1 + LADO * 3; // byte de filtro + RGB
  const bruto = Buffer.alloc(linha * LADO);
  for (let y = 0; y < LADO; y++) {
    for (let x = 0; x < LADO; x++) {
      const dentro = x >= MARGEM && x < LADO - MARGEM && y >= MARGEM && y < LADO - MARGEM;
      bruto.set(dentro ? QUADRO : FUNDO, y * linha + 1 + x * 3);
    }
  }
  const cabecalho = Buffer.alloc(13);
  cabecalho.writeUInt32BE(LADO, 0);
  cabecalho.writeUInt32BE(LADO, 4);
  cabecalho.set([8, 2, 0, 0, 0], 8); // 8 bits, RGB, sem entrelaçamento
  const bytes = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    bloco('IHDR', cabecalho),
    bloco('IDAT', deflateSync(bruto)),
    bloco('IEND', Buffer.alloc(0)),
  ]);
  cache = { bytes, tipo: 'image/png' };
  return cache;
}
