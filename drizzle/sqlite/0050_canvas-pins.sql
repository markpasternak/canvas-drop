CREATE TABLE `canvas_pins` (
	`user_id` text NOT NULL,
	`canvas_id` text NOT NULL,
	`position` text NOT NULL,
	PRIMARY KEY(`user_id`, `canvas_id`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`canvas_id`) REFERENCES `canvases`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `canvas_pins_canvas_idx` ON `canvas_pins` (`canvas_id`);