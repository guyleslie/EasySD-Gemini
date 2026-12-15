// The host test target builds one translation unit per executable.
#include "../Arduino/libraries/ByteQueue/ByteQueue.cpp"
#include <cassert>
#include <cstdio>

int main() {
    volatile ByteQueue queue;
    assert(queue.IsEmpty() && !queue.IsAvailable());
    unsigned produced = 0, consumed = 0;
    for (unsigned round = 0; round < 40; ++round) {
        while (!queue.IsFull()) {
            assert(queue.Size() == int(produced - consumed));
            assert(queue.Size() < QUEUE_MAX_SIZE - 1);
            queue.Enqueue(uint8_t(produced++));
        }
        assert(queue.Size() == QUEUE_MAX_SIZE - 1);
        for (int i = 0; i < 17; ++i) {
            assert(queue.IsAvailable());
            assert(queue.Dequeue() == uint8_t(consumed++));
            assert(queue.Size() == int(produced - consumed));
        }
    }
    queue.Reset();
    assert(queue.Size() == 0 && queue.IsEmpty());
    queue.Enqueue(0xff);
    assert(queue.Dequeue() == 0xff && queue.IsEmpty());
    std::puts("ByteQueue wrap, order, capacity and reset passed");
}
