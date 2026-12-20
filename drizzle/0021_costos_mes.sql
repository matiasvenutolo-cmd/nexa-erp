CREATE TYPE "public"."grupo_costo" AS ENUM('COPOLIMERO', 'PLASTOMER', 'MASTER');--> statement-breakpoint
CREATE TYPE "public"."tipo_gasto" AS ENUM('FABRICA', 'ADMINISTRACION');--> statement-breakpoint
CREATE TYPE "public"."unidad_precio" AS ENUM('PIEZA', 'M2');--> statement-breakpoint
CREATE TABLE "costo_mes" (
	"mes" date PRIMARY KEY NOT NULL,
	"precio_copolimero" numeric(14, 2),
	"precio_plastomer" numeric(14, 2),
	"precio_master" numeric(14, 2),
	"costo_hora_operario" numeric(14, 2),
	"horas_maquina_mes" numeric(10, 2),
	"actualizado_en" timestamp with time zone DEFAULT now() NOT NULL,
	"actualizado_por_id" integer
);
--> statement-breakpoint
CREATE TABLE "gasto_mes" (
	"id" serial PRIMARY KEY NOT NULL,
	"mes" date NOT NULL,
	"concepto" text NOT NULL,
	"tipo" "tipo_gasto" NOT NULL,
	"importe" numeric(16, 2) NOT NULL,
	"porcentaje_nexa" numeric(5, 2) NOT NULL,
	"creado_en" timestamp with time zone DEFAULT now() NOT NULL,
	"usuario_id" integer
);
--> statement-breakpoint
ALTER TABLE "materia_prima" ADD COLUMN "grupo_costo" "grupo_costo";--> statement-breakpoint
ALTER TABLE "producto" ADD COLUMN "precio_venta" numeric(14, 2);--> statement-breakpoint
ALTER TABLE "producto" ADD COLUMN "precio_venta_por" "unidad_precio" DEFAULT 'PIEZA' NOT NULL;--> statement-breakpoint
ALTER TABLE "costo_mes" ADD CONSTRAINT "costo_mes_actualizado_por_id_usuario_id_fk" FOREIGN KEY ("actualizado_por_id") REFERENCES "public"."usuario"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gasto_mes" ADD CONSTRAINT "gasto_mes_usuario_id_usuario_id_fk" FOREIGN KEY ("usuario_id") REFERENCES "public"."usuario"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "gasto_mes_mes_idx" ON "gasto_mes" USING btree ("mes");--> statement-breakpoint
-- Grupo de precio inicial (docs/26): master con master; plastomer con plastomer; el resto de los vírgenes y los sobrantes con el copolímero; la molienda sin costo.
UPDATE "materia_prima" SET "grupo_costo" = CASE
  WHEN "tipo" = 'MASTER' THEN 'MASTER'::"grupo_costo"
  WHEN "tipo" IN ('VIRGEN', 'SOBRANTE') AND "nombre" ILIKE '%plastomer%' AND "nombre" NOT ILIKE '%copolimero%' THEN 'PLASTOMER'::"grupo_costo"
  WHEN "tipo" IN ('VIRGEN', 'SOBRANTE') THEN 'COPOLIMERO'::"grupo_costo"
  ELSE NULL END
WHERE "grupo_costo" IS NULL;
