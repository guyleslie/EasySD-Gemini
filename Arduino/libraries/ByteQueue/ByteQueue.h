#ifndef _BYTE_QUEUE_
#define _BYTE_QUEUE_

#include <stdint.h>

// A power of two keeps wraparound cheap on AVR. The spare slot distinguishes
// full from empty. INT1 owns tail, the consumer owns head.
#define QUEUE_MAX_SIZE 32

class ByteQueue {
    uint8_t item[QUEUE_MAX_SIZE];
    uint8_t head, tail;
    static uint8_t next(uint8_t index) { return (index + 1) % QUEUE_MAX_SIZE; }

 public:
    ByteQueue();
    void Reset() volatile;
    void Enqueue(uint8_t data) volatile;
    uint8_t Dequeue() volatile;
    int8_t Size() const volatile;
    bool IsEmpty() const volatile;
    bool IsAvailable() const volatile;
    bool IsFull() const volatile;
};

#endif 