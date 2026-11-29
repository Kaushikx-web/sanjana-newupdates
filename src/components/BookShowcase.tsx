import { useState } from "react";
import { motion, AnimatePresence } from "motion/react";
import { BOOKS } from "../data";
import { Book } from "../types";
import { ArrowUpRight, BookOpen, Star, ShoppingCart, Check, Tag } from "lucide-react";
import { useStore } from "../context/StoreContext";

export default function BookShowcase() {
  const [selectedBook, setSelectedBook] = useState<Book>(BOOKS[0]);
  const [mazeAtmosphere, setMazeAtmosphere] = useState<string>("");
  const [mazeOutcome, setMazeOutcome] = useState<string>("");
  const [justAddedId, setJustAddedId] = useState<string | null>(null);

  const { addToCart, setIsCartOpen, setActiveDrawerTab, startOrderFlow, cartItems } = useStore();

  const handleAddToCart = async (book: Book) => {
    await addToCart(book, 1);
    setJustAddedId(book.id);
    setTimeout(() => {
      setJustAddedId((prev) => (prev === book.id ? null : prev));
    }, 2000);
  };

  const mazePrompts: Record<string, string> = {
    Dread:
      "You trace the lines of a missing page. The silence between the characters feels like a cold draft blowing through a lock. You realize the narrator has already lied to you three times.",
    Symmetry:
      "The novel's structure mirrors your own heartbeat. Left and right pages match in length and metric weight. You close the book and see the exact same pattern in the shadows of your window blinds.",
    Erasure:
      "The ink on page 142 begins to fade under your gaze. You search for a character's name only to realize they were never mentioned in the first place, yet their presence lingers on every line.",
    Whisper:
      "A low-frequency hum builds in the mountains. The mute cellist writes a single G-sharp on the margin. You suddenly hear the sound of melting snow sliding off the slate roof of your mind.",
  };

  const handleMazeClick = (atmosphere: string) => {
    setMazeAtmosphere(atmosphere);
    setMazeOutcome(mazePrompts[atmosphere]);
  };

  const inCartItem = cartItems.find((item) => item.bookId === selectedBook.id);

  return (
    <section
      id="books"
      className="relative border-t border-alabaster/10 bg-burgundy-950 py-24 px-6 md:px-12"
    >
      <div className="mx-auto max-w-7xl">
        {/* Header */}
        <div className="mb-16 flex flex-col md:flex-row md:items-end md:justify-between">
          <div>
            <span className="font-mono text-[9px] tracking-[0.4em] text-rose-muted uppercase">
              BIBLIOGRAPHY &amp; ARCHIVE
            </span>
            <h2 className="mt-3 font-serif text-4xl font-light text-alabaster tracking-wide md:text-5xl">
              FEATURED <span className="italic font-normal text-rose-cream">NOVEL</span>
            </h2>
          </div>
          <p className="mt-4 max-w-sm font-sans text-xs font-light leading-relaxed text-rose-cream/60 md:mt-0 md:text-right">
            Sanjana&apos;s work is a dark architectural journey exploring memory, symmetry, and
            physical vacancy.
          </p>
        </div>

        {/* Interactive Layout Grid */}
        <div className="grid grid-cols-1 gap-12 lg:grid-cols-12 lg:gap-16">
          {/* LEFT PANEL: Book Selector (4 Cols) */}
          <div className="space-y-4 lg:col-span-4">
            <span className="block font-mono text-[8px] tracking-[0.3em] text-rose-muted uppercase mb-4">
              SELECT WORK
            </span>
            {BOOKS.map((book) => {
              const isSelected = selectedBook.id === book.id;
              return (
                <button
                  key={book.id}
                  onClick={() => {
                    setSelectedBook(book);
                    setMazeAtmosphere("");
                    setMazeOutcome("");
                  }}
                  className={`w-full text-left p-6 border transition-all duration-500 flex flex-col justify-between items-start relative cursor-none group ${
                    isSelected
                      ? "bg-burgundy-900 border-alabaster/20 shadow-xl"
                      : "bg-transparent border-alabaster/5 hover:border-alabaster/10 hover:bg-burgundy-900/40"
                  }`}
                  data-cursor="SELECT"
                >
                  <div className="flex w-full items-center justify-between gap-2">
                    <span className="font-mono text-[9px] text-rose-muted tracking-widest">
                      {book.year}
                    </span>
                    <div className="flex items-center space-x-2">
                      {book.originalPrice && (
                        <span className="font-mono text-[9px] text-rose-muted line-through">
                          {book.originalPrice}
                        </span>
                      )}
                      {book.price && (
                        <span className="font-mono text-[10px] font-semibold text-alabaster tracking-wider">
                          {book.price}
                        </span>
                      )}
                      {book.discountLabel && (
                        <span className="border border-emerald-400/30 bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[8px] tracking-wider text-emerald-300 uppercase">
                          {book.discountLabel}
                        </span>
                      )}
                    </div>
                  </div>

                  <h3
                    className={`mt-4 font-serif text-xl tracking-wider transition-colors duration-300 ${
                      isSelected
                        ? "text-alabaster"
                        : "text-rose-cream/55 group-hover:text-rose-cream"
                    }`}
                  >
                    {book.title}
                  </h3>

                  <span className="mt-2 font-mono text-[9px] tracking-wider text-rose-muted">
                    {book.publisher}
                  </span>

                  {isSelected && (
                    <motion.div
                      layoutId="activeIndicator"
                      className="absolute left-0 top-0 bottom-0 w-[2px] bg-alabaster"
                    />
                  )}
                </button>
              );
            })}

            {/* Subconscious Interactive Component: The Maze */}
            <div className="mt-8 border border-alabaster/10 bg-burgundy-900/40 p-6">
              <span className="flex items-center space-x-1.5 font-mono text-[9px] tracking-widest text-rose-cream uppercase">
                <BookOpen size={10} />
                <span>THE PORTAL OF THE SUB-TEXT</span>
              </span>
              <p className="mt-3 font-sans text-[11px] font-light leading-relaxed text-rose-cream/60">
                Choose a narrative atmospheric element to reveal a hidden textual secret of the
                selected work:
              </p>

              <div className="mt-4 flex flex-wrap gap-2">
                {Object.keys(mazePrompts).map((atm) => (
                  <button
                    key={atm}
                    onClick={() => handleMazeClick(atm)}
                    className={`px-2.5 py-1 font-mono text-[9px] tracking-wider border rounded-sm transition-all duration-300 cursor-none ${
                      mazeAtmosphere === atm
                        ? "bg-alabaster text-burgundy-950 border-alabaster"
                        : "bg-transparent border-alabaster/10 text-rose-cream hover:border-alabaster/30"
                    }`}
                    data-cursor="ATMOSPHERE"
                  >
                    {atm.toUpperCase()}
                  </button>
                ))}
              </div>

              <AnimatePresence mode="wait">
                {mazeOutcome && (
                  <motion.div
                    initial={{ opacity: 0, y: 5 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -5 }}
                    className="mt-4 border-t border-alabaster/10 pt-4"
                  >
                    <p className="font-mono text-[8px] tracking-widest text-rose-muted uppercase">
                      LOCKED PASSAGE REVEALED
                    </p>
                    <p className="mt-2 font-serif text-xs italic leading-relaxed text-alabaster">
                      {mazeOutcome}
                    </p>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          </div>

          {/* RIGHT PANEL: Dynamic Details with Animations (8 Cols) */}
          <div className="lg:col-span-8">
            <AnimatePresence mode="wait">
              <motion.div
                key={selectedBook.id}
                initial={{ opacity: 0, x: 20 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: -20 }}
                transition={{ duration: 0.6, ease: [0.16, 1, 0.3, 1] }}
                className="grid grid-cols-1 gap-8 md:grid-cols-12"
              >
                {/* Book Image */}
                <div className="md:col-span-5">
                  <div className="group relative overflow-hidden rounded-sm border border-alabaster/10 shadow-2xl bg-burgundy-900 aspect-3/4">
                    <img
                      src={selectedBook.coverImage}
                      alt={selectedBook.title}
                      referrerPolicy="no-referrer"
                      className="h-full w-full object-cover transition-all duration-700 group-hover:scale-105"
                      onError={(e) => {
                        const target = e.target as HTMLImageElement;
                        if (selectedBook.id === "dhruv-tara") {
                          target.src =
                            "https://images.unsplash.com/photo-1519681393784-d120267933ba?auto=format&fit=crop&w=1000&q=80";
                        } else {
                          target.src =
                            "https://images.unsplash.com/photo-1543002588-bfa74002ed7e?auto=format&fit=crop&w=1000&q=80";
                        }
                      }}
                    />

                    {/* Discount badge on cover */}
                    {selectedBook.discountLabel && (
                      <div className="absolute top-4 right-4 border border-emerald-300/30 bg-burgundy-950/90 px-2.5 py-1 font-mono text-[9px] tracking-widest text-emerald-300 uppercase shadow-lg">
                        {selectedBook.discountLabel}
                      </div>
                    )}

                    {/* Corner ISBN badge */}
                    <div className="absolute bottom-4 left-4 bg-burgundy-950/90 px-3 py-1.5 border border-alabaster/10">
                      <p className="font-mono text-[9px] tracking-widest text-alabaster">
                        ISBN {selectedBook.isbn}
                      </p>
                    </div>
                  </div>
                </div>

                {/* Book Narrative & Quote */}
                <div className="flex flex-col justify-between md:col-span-7">
                  {/* Info Header */}
                  <div>
                    <div className="flex flex-wrap items-center gap-2 text-rose-muted">
                      <span className="font-mono text-[9px] tracking-widest uppercase">
                        {selectedBook.genre}
                      </span>
                      <span>•</span>
                      <span className="font-mono text-[9px] tracking-widest">
                        {selectedBook.pages} PAGES
                      </span>
                    </div>

                    <h2 className="mt-2 font-serif text-2xl font-light text-alabaster tracking-wide md:text-3xl">
                      {selectedBook.title}
                    </h2>

                    <p className="mt-2 font-serif text-sm italic text-rose-cream/80">
                      {selectedBook.subtitle}
                    </p>

                    {/* Pricing & Discount Callout */}
                    <div className="mt-5 flex flex-wrap items-center gap-3 border border-alabaster/10 bg-burgundy-900/60 px-4 py-3 rounded-sm">
                      <div className="flex items-baseline space-x-2.5">
                        {selectedBook.originalPrice && (
                          <span className="font-mono text-sm text-rose-muted line-through">
                            {selectedBook.originalPrice}
                          </span>
                        )}
                        <span className="font-serif text-2xl font-medium text-alabaster">
                          {selectedBook.price}
                        </span>
                      </div>
                      {selectedBook.discountLabel && (
                        <span className="inline-flex items-center space-x-1 border border-emerald-400/30 bg-emerald-500/15 px-2 py-0.5 font-mono text-[9px] tracking-widest text-emerald-300 uppercase">
                          <Tag size={10} />
                          <span>SPECIAL DISCOUNT • {selectedBook.discountLabel}</span>
                        </span>
                      )}
                    </div>

                    <div className="my-6 h-[1px] bg-alabaster/10" />

                    <p className="font-sans text-xs font-light leading-relaxed text-rose-cream/70">
                      {selectedBook.description}
                    </p>

                    {/* Highly stylized quote block */}
                    <blockquote className="mt-6 border-l-2 border-rose-muted pl-4">
                      <p className="font-serif text-sm italic leading-relaxed text-alabaster">
                        {selectedBook.quote}
                      </p>
                    </blockquote>
                  </div>

                  {/* Accolades & CTA */}
                  <div className="mt-8 border-t border-alabaster/10 pt-6">
                    <span className="block font-mono text-[8px] tracking-[0.25em] text-rose-muted uppercase mb-3">
                      EDITION &amp; DETAILS
                    </span>

                    <ul className="space-y-1.5">
                      {selectedBook.accolades.map((award, i) => (
                        <li key={i} className="flex items-center space-x-2 text-xs text-rose-cream">
                          <Star size={10} className="text-rose-muted fill-rose-muted" />
                          <span className="font-sans font-light">{award}</span>
                        </li>
                      ))}
                    </ul>

                    <div className="mt-6 flex flex-wrap items-center gap-3">
                      {/* Add to Cart Button */}
                      <button
                        onClick={() => void handleAddToCart(selectedBook)}
                        className="inline-flex items-center space-x-2 border border-alabaster bg-alabaster px-5 py-2.5 font-mono text-[10px] tracking-widest text-burgundy-950 hover:bg-transparent hover:text-alabaster transition-all duration-300 cursor-none"
                        data-cursor="ADD"
                      >
                        {justAddedId === selectedBook.id ? (
                          <>
                            <Check size={13} />
                            <span>ADDED TO CART</span>
                          </>
                        ) : (
                          <>
                            <ShoppingCart size={13} />
                            <span>
                              ADD TO CART — {selectedBook.price}
                            </span>
                          </>
                        )}
                      </button>

                      {/* Order Now (starts authentication if not logged in) */}
                      <button
                        onClick={() => startOrderFlow(selectedBook, 1)}
                        className="inline-flex items-center space-x-2 border border-alabaster/40 bg-burgundy-900 px-5 py-2.5 font-mono text-[10px] tracking-widest text-alabaster hover:bg-alabaster hover:text-burgundy-950 transition-all duration-300 cursor-none"
                        data-cursor="ORDER"
                      >
                        <span>ORDER BOOK</span>
                        <ArrowUpRight size={12} />
                      </button>

                      {/* Quick View Cart if already in cart */}
                      {inCartItem && (
                        <button
                          onClick={() => {
                            setActiveDrawerTab("cart");
                            setIsCartOpen(true);
                          }}
                          className="inline-flex items-center space-x-1.5 border border-alabaster/15 px-4 py-2.5 font-mono text-[10px] tracking-widest text-rose-cream hover:border-alabaster hover:text-alabaster transition-all duration-300 cursor-none"
                          data-cursor="CART"
                        >
                          <ShoppingCart size={11} />
                          <span>IN CART ({inCartItem.quantity})</span>
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              </motion.div>
            </AnimatePresence>
          </div>
        </div>
      </div>
    </section>
  );
}
