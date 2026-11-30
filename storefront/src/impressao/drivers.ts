// Impressão direta na impressora térmica, pelo Chrome do aparelho do totem, sem janela de impressão.
// - USB (WebUSB): tablet Android com a impressora no cabo OTG. No Windows, só com o driver WinUSB (o do fabricante
//   prende a impressora); lá o modo serial ou o navegador é o caminho.
// - Serial (Web Serial): Chrome no Windows/computador; impressora USB que aparece como porta COM, ou Bluetooth pareada
//   no sistema como porta COM.
// - Bluetooth (Web Bluetooth): impressoras térmicas Bluetooth de baixo consumo (BLE), comuns nas portáteis de 58 mm.
// A primeira vez pede autorização (toque em "Configurar impressora" no totem); o navegador lembra a impressora e as
// impressões seguintes saem sozinhas.

export type ModoDireto = 'usb' | 'serial' | 'bluetooth';

export interface ImpressoraDireta {
  /** O navegador do aparelho tem como falar com esse tipo de impressora. */
  suportado(): boolean;
  /** Nome da impressora já autorizada, ou null se ainda não há. */
  conectada(): Promise<string | null>;
  /** Pede ao cliente/instalador para escolher a impressora (precisa de um toque na tela). */
  conectar(): Promise<string>;
  /** Manda os comandos ESC/POS. */
  enviar(dados: Uint8Array): Promise<void>;
}

export class ErroImpressora extends Error {}

// ── Tipos mínimos das APIs do Chrome (não estão no TypeScript padrão) ─────────────
interface EndpointUsb {
  endpointNumber: number;
  direction: 'in' | 'out';
  type: string;
}
interface InterfaceUsb {
  interfaceNumber: number;
  claimed: boolean;
  alternate: { interfaceClass: number; endpoints: EndpointUsb[] };
}
interface DispositivoUsb {
  productName?: string;
  opened: boolean;
  configuration: { interfaces: InterfaceUsb[] } | null;
  open(): Promise<void>;
  selectConfiguration(n: number): Promise<void>;
  claimInterface(n: number): Promise<void>;
  transferOut(endpoint: number, dados: Uint8Array): Promise<unknown>;
}
interface ApiUsb {
  getDevices(): Promise<DispositivoUsb[]>;
  requestDevice(opcoes: { filters: object[] }): Promise<DispositivoUsb>;
}
interface PortaSerial {
  writable: WritableStream<Uint8Array> | null;
  open(opcoes: { baudRate: number }): Promise<void>;
  getInfo?(): { usbVendorId?: number };
}
interface ApiSerial {
  getPorts(): Promise<PortaSerial[]>;
  requestPort(): Promise<PortaSerial>;
}
interface CaracteristicaBle {
  properties: { write: boolean; writeWithoutResponse: boolean };
  writeValue(dados: Uint8Array): Promise<void>;
  writeValueWithoutResponse?(dados: Uint8Array): Promise<void>;
}
interface DispositivoBle {
  name?: string;
  gatt?: {
    connected: boolean;
    connect(): Promise<{ getPrimaryServices(): Promise<{ getCharacteristics(): Promise<CaracteristicaBle[]> }[]> }>;
  };
}
interface ApiBluetooth {
  requestDevice(opcoes: { acceptAllDevices: boolean; optionalServices: (number | string)[] }): Promise<DispositivoBle>;
  getDevices?(): Promise<DispositivoBle[]>;
}

const nav = () => navigator as unknown as { usb?: ApiUsb; serial?: ApiSerial; bluetooth?: ApiBluetooth };

// ── USB ──────────────────────────────────────────────────────────────────────────
const CLASSE_IMPRESSORA = 7;

/** Abre a impressora e devolve o endpoint de saída (bulk OUT), de preferência o da interface de impressora. */
async function prepararUsb(d: DispositivoUsb): Promise<number> {
  if (!d.opened) await d.open();
  if (!d.configuration) await d.selectConfiguration(1);
  const interfaces = d.configuration?.interfaces ?? [];
  const saida = (i: InterfaceUsb) => i.alternate.endpoints.find((e) => e.direction === 'out' && e.type === 'bulk');
  const escolhida = interfaces.find((i) => i.alternate.interfaceClass === CLASSE_IMPRESSORA && saida(i)) ?? interfaces.find((i) => saida(i));
  if (!escolhida) throw new ErroImpressora('Este aparelho USB não parece ser uma impressora.');
  if (!escolhida.claimed) await d.claimInterface(escolhida.interfaceNumber);
  return saida(escolhida)!.endpointNumber;
}

const usb: ImpressoraDireta = {
  suportado: () => !!nav().usb,
  async conectada() {
    const [d] = (await nav().usb?.getDevices()) ?? [];
    return d ? d.productName || 'Impressora USB' : null;
  },
  async conectar() {
    const d = await nav().usb!.requestDevice({ filters: [] });
    await prepararUsb(d);
    return d.productName || 'Impressora USB';
  },
  async enviar(dados) {
    const [d] = (await nav().usb?.getDevices()) ?? [];
    if (!d) throw new ErroImpressora('Nenhuma impressora USB autorizada neste aparelho.');
    await d.transferOut(await prepararUsb(d), dados);
  },
};

// ── Serial / COM ─────────────────────────────────────────────────────────────────
/** Velocidade padrão das térmicas seriais (a porta USB virtual ignora). */
const VELOCIDADE_SERIAL = 9600;

const serial: ImpressoraDireta = {
  suportado: () => !!nav().serial,
  async conectada() {
    const [p] = (await nav().serial?.getPorts()) ?? [];
    return p ? 'Impressora serial' : null;
  },
  async conectar() {
    await nav().serial!.requestPort();
    return 'Impressora serial';
  },
  async enviar(dados) {
    const [p] = (await nav().serial?.getPorts()) ?? [];
    if (!p) throw new ErroImpressora('Nenhuma impressora serial autorizada neste aparelho.');
    if (!p.writable) await p.open({ baudRate: VELOCIDADE_SERIAL });
    const escritor = p.writable!.getWriter();
    try {
      await escritor.write(dados);
    } finally {
      escritor.releaseLock();
    }
  },
};

// ── Bluetooth (BLE) ──────────────────────────────────────────────────────────────
/** Serviços usados pelas térmicas BLE mais comuns (genéricas de 58 mm, Elgin, Knup, Goojprt, Xprinter...). */
export const SERVICOS_BLE: (number | string)[] = [
  0x18f0,
  0xff00,
  0xffe0,
  0xfee7,
  'e7810a71-73ae-499d-8c15-faa9aef0c3f2',
  '49535343-fe7d-4ae5-8fa9-9fafd205e455',
  '000018f0-0000-1000-8000-00805f9b34fb',
];
/** As térmicas BLE aceitam pacotes pequenos: o comprovante vai em pedaços. */
const PEDACO_BLE = 100;

let bleAtual: { dispositivo: DispositivoBle; caracteristica: CaracteristicaBle } | null = null;

async function caracteristicaDe(d: DispositivoBle): Promise<CaracteristicaBle> {
  if (!d.gatt) throw new ErroImpressora('Este aparelho Bluetooth não aceita conexão.');
  const servidor = await d.gatt.connect();
  for (const servico of await servidor.getPrimaryServices()) {
    for (const c of await servico.getCharacteristics()) if (c.properties.writeWithoutResponse || c.properties.write) return c;
  }
  throw new ErroImpressora('Este aparelho Bluetooth não parece ser uma impressora.');
}

async function bleConectada(): Promise<typeof bleAtual> {
  if (bleAtual?.dispositivo.gatt?.connected) return bleAtual;
  // Depois de reabrir o app: o Chrome pode lembrar a impressora autorizada (getDevices), sem pedir de novo.
  const d = bleAtual?.dispositivo ?? ((await nav().bluetooth?.getDevices?.()) ?? [])[0];
  if (!d) return null;
  bleAtual = { dispositivo: d, caracteristica: await caracteristicaDe(d) };
  return bleAtual;
}

const bluetooth: ImpressoraDireta = {
  suportado: () => !!nav().bluetooth,
  async conectada() {
    try {
      const atual = await bleConectada();
      return atual ? atual.dispositivo.name || 'Impressora Bluetooth' : null;
    } catch {
      return null;
    }
  },
  async conectar() {
    const d = await nav().bluetooth!.requestDevice({ acceptAllDevices: true, optionalServices: SERVICOS_BLE });
    bleAtual = { dispositivo: d, caracteristica: await caracteristicaDe(d) };
    return d.name || 'Impressora Bluetooth';
  },
  async enviar(dados) {
    const atual = await bleConectada();
    if (!atual) throw new ErroImpressora('A impressora Bluetooth não está conectada.');
    const c = atual.caracteristica;
    for (let i = 0; i < dados.length; i += PEDACO_BLE) {
      const pedaco = dados.slice(i, i + PEDACO_BLE);
      if (c.properties.writeWithoutResponse && c.writeValueWithoutResponse) await c.writeValueWithoutResponse(pedaco);
      else await c.writeValue(pedaco);
    }
  },
};

const DRIVERS: Record<ModoDireto, ImpressoraDireta> = { usb, serial, bluetooth };

export const NOMES_MODO: Record<ModoDireto, string> = { usb: 'USB', serial: 'serial (COM)', bluetooth: 'Bluetooth' };

/** A impressora direta do modo (null para "navegador" e "nenhuma"). */
export function impressoraDireta(modo: string): ImpressoraDireta | null {
  return modo in DRIVERS ? DRIVERS[modo as ModoDireto] : null;
}

/** Só para os testes: esquece a impressora Bluetooth da memória. */
export function esquecerBluetooth(): void {
  bleAtual = null;
}
