CREATE TABLE "scripture_book_names" (
	"book_id" text NOT NULL,
	"language" text NOT NULL,
	"name" text NOT NULL,
	"abbreviations" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"aliases" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"strict_aliases" jsonb DEFAULT '[]'::jsonb NOT NULL,
	CONSTRAINT "scripture_book_names_book_id_language_pk" PRIMARY KEY("book_id","language")
);
--> statement-breakpoint
CREATE TABLE "scripture_books" (
	"book_id" text PRIMARY KEY NOT NULL,
	"volume" text NOT NULL,
	"ord" integer NOT NULL,
	"chapters" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "scripture_verses" (
	"language" text NOT NULL,
	"book_id" text NOT NULL,
	"chapter" integer NOT NULL,
	"verse" integer NOT NULL,
	"text" text NOT NULL,
	"canonical_key" text NOT NULL,
	"anchor" text NOT NULL,
	"url" text NOT NULL,
	"ref" text NOT NULL,
	"cross_refs" jsonb DEFAULT '[]'::jsonb NOT NULL,
	CONSTRAINT "scripture_verses_language_book_id_chapter_verse_pk" PRIMARY KEY("language","book_id","chapter","verse")
);
--> statement-breakpoint
ALTER TABLE "scripture_book_names" ADD CONSTRAINT "scripture_book_names_book_id_scripture_books_book_id_fk" FOREIGN KEY ("book_id") REFERENCES "public"."scripture_books"("book_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "scripture_book_names_language_idx" ON "scripture_book_names" USING btree ("language");--> statement-breakpoint
CREATE INDEX "scripture_verses_canonical_idx" ON "scripture_verses" USING btree ("canonical_key");