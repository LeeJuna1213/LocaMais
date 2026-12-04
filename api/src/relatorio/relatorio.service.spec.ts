import { DataSource } from 'typeorm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RelatorioService } from './relatorio.service.js';

describe('RelatorioService filtros e limites de data', () => {
  let db: DataSource;
  let service: RelatorioService;

  beforeEach(async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-04T12:00:00'));
    db = new DataSource({ type: 'better-sqlite3', database: ':memory:' });
    await db.initialize();
    await db.query('CREATE TABLE carros (id INTEGER PRIMARY KEY, marca TEXT, modelo TEXT, placa TEXT, quilometragem INTEGER)');
    await db.query('CREATE TABLE reservas (id TEXT PRIMARY KEY, car_id INTEGER, dataRetirada DATETIME, status TEXT)');
    await db.query('CREATE TABLE locacoes (id TEXT PRIMARY KEY, reservation_id TEXT)');
    await db.query('CREATE TABLE pagamentos (id TEXT PRIMARY KEY, status TEXT, updated_at DATETIME, data DATETIME, valor NUMERIC, locacao_id TEXT, reservation_id TEXT)');
    await db.query('CREATE TABLE revisoes (id TEXT PRIMARY KEY, data DATETIME, descricao TEXT, valor NUMERIC, km INTEGER, carro_id INTEGER)');
    await db.query('CREATE TABLE vistorias (id TEXT PRIMARY KEY, tipo TEXT, data DATETIME, observacoes TEXT, km INTEGER, valor NUMERIC, carro_id INTEGER)');
    await db.query(`INSERT INTO carros VALUES
      (1, 'Marca', 'A', 'AAA1234', 5000), (2, 'Marca', 'B', 'BBB1234', 8000)`);
    await db.query(`INSERT INTO reservas VALUES
      ('r1', 1, '2026-11-10 12:00:00', 'confirmada'),
      ('r2', 2, '2026-11-25 23:59:59', 'pendente'),
      ('r3', 1, '2026-11-26 00:00:00', 'confirmada'),
      ('r4', 1, '2026-11-09 12:00:00', 'cancelada')`);
    await db.query(`INSERT INTO locacoes VALUES ('l1','r1'), ('l2','r2'), ('l3','r3')`);
    await db.query(`INSERT INTO pagamentos VALUES
      ('p1','aprovado','2026-11-10 08:00:00','2026-11-10 07:00:00',100,'l1','r1'),
      ('p2','aprovado','2026-11-25 23:59:59','2026-11-25 22:00:00',140,'l2','r2'),
      ('p3','aprovado','2026-11-26 00:00:00','2026-11-25 23:00:00',300,'l3','r3'),
      ('p4','pendente','2026-11-15 00:00:00','2026-11-15 10:00:00',50,NULL,'r1'),
      ('p5','cancelado','2026-11-16 00:00:00','2026-11-16 10:00:00',500,NULL,'r1')`);
    await db.query(`INSERT INTO revisoes VALUES
      ('v1','2026-11-10 09:00:00','Revisão A',80,1000,1),
      ('v2','2026-11-25 23:59:59','Revisão B',100,2000,2),
      ('v3','2026-11-26 00:00:00','Revisão fora do intervalo',200,3000,1)`);
    await db.query(`INSERT INTO vistorias VALUES
      ('i1','periodica','2026-11-10 09:00:00','Vistoria A',1000,30,1),
      ('i2','periodica','2026-11-25 23:59:59','Vistoria B',2000,40,2),
      ('i3','periodica','2026-11-26 00:00:00','Vistoria fora do intervalo',3000,50,1)`);
    service = new RelatorioService(db);
  });

  afterEach(async () => { await db.destroy(); vi.useRealTimers(); });

  it('preserves the unfiltered default report and its pending-versus-received totals', async () => {
    const report = await service.get({});
    expect(report.filtros).toEqual({ de: null, ate: null, carroId: null });
    expect(report.mensalReceita).toEqual([
      expect.objectContaining({ mes: '2026-12', recebido: 0, pendente: 0, pagamentosConfirmados: 0, locacoesPagas: 0 }),
      expect.objectContaining({ mes: '2026-11', recebido: 540, pendente: 50, pagamentosConfirmados: 3, locacoesPagas: 3 }),
    ]);
    expect(report.revisoes).toHaveLength(3);
    expect(report.vistorias).toHaveLength(3);
  });

  it('keeps real current-month payments and rentals in the monthly row', async () => {
    await db.query("INSERT INTO reservas VALUES ('r-current', 1, '2026-12-03 12:00:00', 'confirmada')");
    await db.query("INSERT INTO locacoes VALUES ('l-current','r-current')");
    await db.query("INSERT INTO pagamentos VALUES ('p-current','aprovado','2026-12-03 14:00:00','2026-12-03 13:00:00',75,'l-current','r-current')");

    const report = await service.get({});

    expect(report.mensalReceita[0].mes).toBe('2026-12');
    expect(report.mensalReceita.find((row) => row.mes === '2026-12')).toMatchObject({
      recebido: 75, pagamentosConfirmados: 1, locacoesPagas: 1,
    });
  });

  it('aplica datas inclusivas nas pontas, soma recebidos aprovados e separa pendências', async () => {
    const report = await service.get({ de: '2026-11-10', ate: '2026-11-25' });
    expect(report.filtros).toEqual({ de: '2026-11-10', ate: '2026-11-25', carroId: null });
    expect(report.mensalReceita).toEqual([
      expect.objectContaining({ mes: '2026-11', recebido: 240, pendente: 50, pagamentosConfirmados: 2, locacoesPagas: 2 }),
    ]);
    expect(report.reservasMensais).toEqual([
      expect.objectContaining({ mes: '2026-11', efetivadas: 2, pendentes: 1, confirmadas: 1, locacoes: 2 }),
    ]);
    expect(report.revisoes.map((row) => row.id)).toEqual(['v2', 'v1']);
    expect(report.vistorias.map((row) => row.id)).toEqual(['i2', 'i1']);
  });

  it('combines date and vehicle filters across the report datasets', async () => {
    const report = await service.get({ de: '2026-11-10', ate: '2026-11-25', carroId: 2 });
    expect(report.mensalReceita).toEqual([
      expect.objectContaining({ recebido: 140, pendente: 0, pagamentosConfirmados: 1, locacoesPagas: 1 }),
    ]);
    expect(report.reservasPorVeiculoMes).toHaveLength(1);
    expect(report.reservasPorVeiculoMes[0].carro_id).toBe(2);
    expect(report.revisoes.map((row) => row.id)).toEqual(['v2']);
    expect(report.vistorias.map((row) => row.id)).toEqual(['i2']);
    expect(report.veiculos.map((row) => row.carro_id)).toEqual([2]);
  });

  it('includes exactly the selected end day and excludes the following midnight', async () => {
    const report = await service.get({ de: '2026-11-25', ate: '2026-11-25' });
    expect(report.mensalReceita[0]).toMatchObject({ recebido: 140, pagamentosConfirmados: 1 });
    expect(report.revisoes.map((row) => row.id)).toEqual(['v2']);
    expect(report.vistorias.map((row) => row.id)).toEqual(['i2']);
  });

  it('returns empty datasets for a period with no records and rejects invalid calendar dates', async () => {
    const report = await service.get({ de: '2027-01-01', ate: '2027-01-31' });
    expect(report.mensalReceita).toEqual([
      expect.objectContaining({ mes: '2027-01', recebido: 0, pendente: 0, pagamentosConfirmados: 0, locacoesPagas: 0 }),
    ]);
    expect(report.reservasMensais).toEqual([]);
    expect(report.revisoes).toEqual([]);
    expect(report.vistorias).toEqual([]);
    await expect(service.get({ de: '2026-02-30' })).rejects.toThrow('Data inicial inválida.');
    await expect(service.get({ ate: '2026-11-01', de: '2026-11-02' })).rejects.toThrow('A data inicial não pode ser posterior à final.');
  });

  it('fills missing months inside a custom range without extending it to the current month', async () => {
    const report = await service.get({ de: '2026-09-20', ate: '2026-12-02' });
    expect(report.mensalReceita.map((row) => row.mes)).toEqual(['2026-12', '2026-11', '2026-10', '2026-09']);
    expect(report.mensalReceita.slice(2)).toEqual([
      expect.objectContaining({ recebido: 0, pendente: 0, pagamentosConfirmados: 0, locacoesPagas: 0 }),
      expect.objectContaining({ recebido: 0, pendente: 0, pagamentosConfirmados: 0, locacoesPagas: 0 }),
    ]);
  });
});
