// Sorting algorithms as generators. Each one sorts `a` in place and yields a step so the page can animate it:
//   {type: 'compare', i, j}  before comparing a[i] with a[j]
//   {type: 'swap', i, j}     after swapping a[i] and a[j]
//   {type: 'sorted', i}      once a[i] is in its final place

/** Bubble sort: walk the array swapping neighbours that are out of order; the largest value "bubbles" to the end. */
function* bubbleSort(a) {
  for (let end = a.length - 1; end > 0; end--) {
    for (let i = 0; i < end; i++) {
      yield {type: 'compare', i, j: i + 1};
      if (a[i] > a[i + 1]) {
        [a[i], a[i + 1]] = [a[i + 1], a[i]];
        yield {type: 'swap', i, j: i + 1};
      }
    }
    yield {type: 'sorted', i: end};
  }
  if (a.length > 0) yield {type: 'sorted', i: 0};
}

/** Insertion sort: take each value in turn and slide it left until the part before it is in order. */
function* insertionSort(a) {
  for (let i = 1; i < a.length; i++) {
    for (let j = i; j > 0; j--) {
      yield {type: 'compare', i: j - 1, j};
      if (a[j - 1] <= a[j]) break;
      [a[j - 1], a[j]] = [a[j], a[j - 1]];
      yield {type: 'swap', i: j - 1, j};
    }
  }
  for (let i = 0; i < a.length; i++) yield {type: 'sorted', i};
}

/** Selection sort: find the smallest remaining value and swap it to the front. */
function* selectionSort(a) {
  for (let i = 0; i < a.length - 1; i++) {
    let min = i;
    for (let j = i + 1; j < a.length; j++) {
      yield {type: 'compare', i: min, j};
      if (a[j] < a[min]) min = j;
    }
    if (min !== i) {
      [a[i], a[min]] = [a[min], a[i]];
      yield {type: 'swap', i, j: min};
    }
    yield {type: 'sorted', i};
  }
  if (a.length > 0) yield {type: 'sorted', i: a.length - 1};
}

/**
 * Quick sort: pick the last value as the pivot, move everything smaller to its left, put the pivot in between,
 * then sort the two sides the same way.
 */
function* quickSort(a, lo = 0, hi = a.length - 1) {
  if (lo > hi) return;
  if (lo === hi) {
    yield {type: 'sorted', i: lo};
    return;
  }
  const pivot = a[hi];
  let p = lo; // everything before p is smaller than the pivot
  for (let i = lo; i < hi; i++) {
    yield {type: 'compare', i, j: hi};
    if (a[i] < pivot) {
      if (i !== p) {
        [a[i], a[p]] = [a[p], a[i]];
        yield {type: 'swap', i, j: p};
      }
      p++;
    }
  }
  if (p !== hi) {
    [a[p], a[hi]] = [a[hi], a[p]];
    yield {type: 'swap', i: p, j: hi};
  }
  yield {type: 'sorted', i: p};
  yield* quickSort(a, lo, p - 1);
  yield* quickSort(a, p + 1, hi);
}

const ALGORITHMS = {
  bubble: {name: '冒泡排序', run: bubbleSort},
  insertion: {name: '插入排序', run: insertionSort},
  selection: {name: '选择排序', run: selectionSort},
  quick: {name: '快速排序', run: quickSort},
};
