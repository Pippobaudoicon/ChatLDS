CREATE TABLE "scripture_books" (
	"book_id" text PRIMARY KEY NOT NULL,
	"volume" text NOT NULL,
	"ord" integer NOT NULL,
	"name_eng" text NOT NULL,
	"name_ita" text NOT NULL,
	"chapters" integer NOT NULL,
	"abbr_eng" text NOT NULL,
	"abbr_ita" text NOT NULL,
	"aliases" jsonb DEFAULT '[]'::jsonb NOT NULL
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
CREATE INDEX "scripture_verses_canonical_idx" ON "scripture_verses" USING btree ("canonical_key");