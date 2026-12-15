/** A room's database file, as text. Wrangler bundles .sql that way. */
declare module "*.sql" {
	const text: string;
	export default text;
}
