#include "ByteQueue.h"

ByteQueue::ByteQueue() {
    Reset();
}

void ByteQueue::Reset() volatile {
    head = 0;
    tail = 0;
}

void ByteQueue::Enqueue(uint8_t data) volatile {
    const uint8_t pos = tail;
    item[pos] = data;
    tail = next(pos);
}

uint8_t ByteQueue::Dequeue() volatile {
    const uint8_t pos = head;
    const uint8_t value = item[pos];
    head = next(pos);
    return value;
}

int8_t ByteQueue::Size() const volatile {
    return (tail + QUEUE_MAX_SIZE - head) % QUEUE_MAX_SIZE;
}

bool ByteQueue::IsEmpty() const volatile {
    return head == tail;
}

bool ByteQueue::IsAvailable() const volatile {
    return !IsEmpty();
}

bool ByteQueue::IsFull() const volatile {
    return head == next(tail);
}
