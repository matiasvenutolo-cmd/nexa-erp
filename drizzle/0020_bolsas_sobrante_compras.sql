ALTER TYPE "public"."estado_compra" ADD VALUE 'STANDBY';--> statement-breakpoint
ALTER TABLE "compra_mp" ADD COLUMN "urgente" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "materia_prima" ADD COLUMN "reemplazado_por_id" integer;--> statement-breakpoint
ALTER TABLE "materia_prima" ADD COLUMN "composicion" text;--> statement-breakpoint
ALTER TABLE "movimiento_maquina" ADD COLUMN "pasado_en" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "movimiento_maquina" ADD COLUMN "pasado_por_id" integer;--> statement-breakpoint
ALTER TABLE "movimiento_maquina" ADD COLUMN "kg_pesado" numeric(14, 3);--> statement-breakpoint
ALTER TABLE "retiro_mp" ADD COLUMN "presentacion_id" integer;--> statement-breakpoint
ALTER TABLE "movimiento_maquina" ADD CONSTRAINT "movimiento_maquina_pasado_por_id_usuario_id_fk" FOREIGN KEY ("pasado_por_id") REFERENCES "public"."usuario"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
-- Sobrantes ya registrados (antes iban directo al stock general): quedan como pasados.
UPDATE "movimiento_maquina" SET "pasado_en" = "fecha" WHERE "tipo" = 'SOBRANTE' AND "pasado_en" IS NULL;
