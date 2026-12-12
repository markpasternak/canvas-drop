CREATE TABLE "canvas_pins" (
	"user_id" text NOT NULL,
	"canvas_id" text NOT NULL,
	"position" text NOT NULL,
	CONSTRAINT "canvas_pins_user_id_canvas_id_pk" PRIMARY KEY("user_id","canvas_id")
);
--> statement-breakpoint
ALTER TABLE "canvas_pins" ADD CONSTRAINT "canvas_pins_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "canvas_pins" ADD CONSTRAINT "canvas_pins_canvas_id_canvases_id_fk" FOREIGN KEY ("canvas_id") REFERENCES "public"."canvases"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "canvas_pins_canvas_idx" ON "canvas_pins" USING btree ("canvas_id");