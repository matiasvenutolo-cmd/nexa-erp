CREATE TYPE "public"."forma_entrega" AS ENUM('CAJA', 'PALLET');--> statement-breakpoint
ALTER TABLE "caja" ADD COLUMN "es_pallet" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "caja" ADD COLUMN "pedido_linea_id" integer;--> statement-breakpoint
ALTER TABLE "pedido" ADD COLUMN "forma_entrega" "forma_entrega" DEFAULT 'CAJA' NOT NULL;--> statement-breakpoint
INSERT INTO "parametro" ("clave", "valor", "descripcion", "unidad") VALUES
  ('pallet_minimo_baldosas', 200, 'Cantidad mínima de baldosas (pisos) para que un pedido se pueda entregar palletizado. Con menos, va en cajas.', 'baldosas')
ON CONFLICT ("clave") DO NOTHING;
